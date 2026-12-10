// Correos programados del panel («Programar envío»).
//
// - El panel guarda el correo en public.correo_programados con la hora elegida
//   (ver supabase/setup-correo-programados.sql). El cuerpo se arma al
//   programarlo, con la firma de ese momento, y no cambia hasta que se edite:
//   así cada reintento manda exactamente lo mismo y las claves de idempotencia
//   de Resend evitan que salga dos veces.
// - pg_cron revisa la tabla cada minuto y, solo si hay alguno vencido, llama a la
//   función correo-programador con un secreto compartido. La función toma los
//   vencidos (FOR UPDATE SKIP LOCKED, en correo_tomar_programados) y los envía
//   por Resend Inboxes igual que un envío inmediato: el correo queda en Enviados
//   y en su conversación.
// - Si Resend falla, se reintenta con espera creciente. Con el cupo diario
//   agotado se espera al reinicio (7:00 p. m. en Colombia) sin gastar intentos.
//   Si no se puede enviar, queda «No se envió» en la carpeta Programados y llega
//   un aviso a Gmail.

import { almacenSupabase } from './almacen.js';
import { ErrorUsuario, bienFormado, ejecutarEnvio } from './envio.js';
import { error, escaparHtml, json } from './http.js';
import { clienteResend, guardarCabeceraCuota } from './resend.js';

export const MAX_PENDIENTES = 50; // programados abiertos a la vez (sin envíos masivos)
export const ANTICIPACION_MINIMA_MS = 60_000; // 1 minuto
export const ANTICIPACION_MAXIMA_MS = 366 * 86_400_000; // 1 año
export const MAX_INTENTOS = 5;
export const LOTE = 5; // correos por llamada del programador (cada minuto)
const ESPERAS_MIN = [1, 5, 15, 60]; // espera antes del 2.º, 3.º, 4.º y 5.º intento
const BLOQUEO_MS = 3 * 60_000; // igual que en correo_tomar_programados
// Resend recuerda una clave de idempotencia 24 horas. Una respuesta o un reenvío
// no se reintenta solo pasado ese plazo desde el primer intento que pudo haber
// salido (Resend no respondió o falló de su lado): si salió sin que llegara la
// confirmación, reintentarlo podría mandarlo dos veces. Los intentos que Resend
// rechazó sin enviar (cupo agotado, «espera un momento») no cuentan.
const PLAZO_REINTENTO_MS = 23 * 3_600_000;
export const ESTADOS_ABIERTOS = ['pendiente', 'enviando', 'fallido'];
const ESTADOS_EDITABLES = ['pendiente', 'fallido'];
const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RE_FECHA = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(?:Z|[+-](\d{2}):(\d{2}))$/;
// Tabla o función que no existe (falta ejecutar el SQL).
const SIN_TABLA = new Set(['42P01', '42883', 'PGRST202', 'PGRST205']);

const TABLA = 'correo_programados';
const COLUMNAS_LISTA =
  'id,bandeja,modo,hilo,correo,resumen_para,cc,cco,asunto,extracto,programado_para,estado,intentos,ultimo_error,creado';
const COLUMNAS_DETALLE = `${COLUMNAS_LISTA},para,mensaje,firma,cita,cuerpo_texto,cuerpo_html,siguiente_intento,enviado_en`;

// Lo que el panel ve de una fila en la lista (sin claves ni cuerpo).
export function resumenFila(f) {
  return Object.fromEntries(COLUMNAS_LISTA.split(',').map((k) => [k, f[k] ?? null]));
}

// Cambios para tomar un programado y enviarlo en seguida («Enviar ahora», o
// «Enviar» al editarlo). Lo pidió la persona: los intentos anteriores ya no
// cuentan para el plazo de un día.
export function camposTomado() {
  return {
    estado: 'enviando',
    intentos: 1,
    primer_intento: null,
    bloqueado_hasta: new Date(Date.now() + BLOQUEO_MS).toISOString(),
  };
}

export function idProgramado(valor) {
  if (typeof valor !== 'string' || !RE_UUID.test(valor)) throw new ErrorUsuario('Identificador inválido: programado.');
  return valor.toLowerCase();
}

// Hora elegida en el panel (ISO 8601 con zona: el panel la manda en UTC).
export function leerProgramacion(valor, ahora = Date.now()) {
  const m = typeof valor === 'string' ? RE_FECHA.exec(valor) : null;
  let ms = Number.NaN;
  if (m) {
    // Una fecha que exista (Date.parse convierte «30 de febrero» en 2 de marzo).
    const [a, mes, dia, h, min, s, zh, zm] = m.slice(1).map((x) => Number(x ?? 0));
    const existe = mes >= 1 && mes <= 12 && new Date(Date.UTC(a, mes - 1, dia)).getUTCDate() === dia;
    if (existe && h <= 23 && min <= 59 && s <= 59 && zh <= 23 && zm <= 59) ms = Date.parse(valor);
  }
  if (!Number.isFinite(ms)) throw new ErrorUsuario('Fecha de envío inválida.');
  // 5 s de margen por la demora de la red.
  if (ms < ahora + ANTICIPACION_MINIMA_MS - 5_000) throw new ErrorUsuario('Elige una hora al menos 1 minuto en el futuro.');
  if (ms > ahora + ANTICIPACION_MAXIMA_MS) throw new ErrorUsuario('Solo se puede programar hasta un año adelante.');
  return new Date(ms);
}

// Una línea de hasta `max` caracteres. Corta por caracteres completos (no parte
// un emoji en dos: Postgres rechaza un texto con medio emoji).
function recortar(texto, max) {
  const t = bienFormado(String(texto ?? '')).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const caracteres = Array.from(t);
  return caracteres.length > max ? caracteres.slice(0, max - 1).join('') + '…' : t;
}

// Destinatarios que se muestran en el panel. En las respuestas los fija Resend
// al enviar; el panel manda los que mostraba (solo para mostrarlos).
export function resumenPara(envio, paraTexto) {
  const texto = envio.modo === 'nuevo' || envio.modo === 'reenviar' ? envio.para.join(', ') : paraTexto;
  return recortar(typeof texto === 'string' ? texto : '', 1000);
}

// Campos del contenido (al crear y al editar).
export function camposContenido(envio, cuerpo, resumen) {
  return {
    para: envio.para,
    cc: envio.cc,
    cco: envio.cco,
    resumen_para: resumen,
    asunto: envio.asunto,
    mensaje: envio.mensaje,
    extracto: recortar(envio.mensaje, 200),
    firma: envio.firma,
    cita: envio.cita,
    cuerpo_texto: cuerpo.text,
    cuerpo_html: cuerpo.html,
  };
}

// `contenido`: de camposContenido.
export function nuevaFila({ envio, contenido, cuando, clave }) {
  return {
    clave,
    clave_envio: crypto.randomUUID(),
    bandeja: envio.inboxId,
    modo: envio.modo,
    hilo: envio.hilo,
    correo: envio.correo,
    ...contenido,
    programado_para: cuando.toISOString(),
    siguiente_intento: cuando.toISOString(),
    estado: 'pendiente',
  };
}

function envioDesdeFila(f) {
  return {
    modo: f.modo,
    inboxId: f.bandeja,
    para: f.para || [],
    cc: f.cc || [],
    cco: f.cco || [],
    asunto: f.asunto || '',
    mensaje: f.mensaje,
    firma: f.firma,
    cita: f.cita,
    hilo: f.hilo,
    correo: f.correo,
  };
}

// Las claves cambian solo cuando se edita el correo (clave_envio nueva): los
// reintentos del mismo contenido usan las mismas y Resend no lo envía dos veces.
const clavesDe = (f) => ({ borrador: `prog-${f.clave_envio}-b`, envio: `prog-${f.clave_envio}-e` });

function falla(err, accion) {
  const sinTabla = !!err && SIN_TABLA.has(err.code);
  console.error('correo_programados:', accion, err && err.code, err && err.message);
  return Object.assign(
    new Error(
      sinTabla
        ? 'Faltan los correos programados en Supabase: ejecuta supabase/setup-correo-programados.sql en el SQL Editor.'
        : 'No se pudieron leer o guardar los correos programados. Inténtalo de nuevo.',
    ),
    { estado: sinTabla ? 503 : 502 },
  );
}

// Acceso a la tabla. `supa` es un cliente de supabase-js con la clave de servicio:
// la API del panel lo usa después de comprobar que es el administrador, y el
// programador, después de comprobar su secreto.
export function tablaProgramados(supa) {
  const t = () => supa.from(TABLA);
  const datos = (accion, { data, error: err }) => {
    if (err) throw falla(err, accion);
    return data;
  };
  const ahoraIso = () => new Date().toISOString();

  return {
    async listar(bandeja) {
      return datos(
        'listar',
        await t()
          .select(COLUMNAS_LISTA)
          .eq('bandeja', bandeja)
          .in('estado', ESTADOS_ABIERTOS)
          .order('programado_para', { ascending: true })
          .limit(200),
      );
    },
    // { bandeja, estado } de los abiertos, para los contadores de la carpeta.
    async abiertos() {
      return datos('contar', await t().select('bandeja,estado').in('estado', ESTADOS_ABIERTOS).limit(1000));
    },
    async porHilo(bandeja, hilo) {
      return datos(
        'hilo',
        await t()
          .select(COLUMNAS_LISTA)
          .eq('bandeja', bandeja)
          .eq('hilo', hilo)
          .in('estado', ESTADOS_ABIERTOS)
          .order('programado_para', { ascending: true })
          .limit(20),
      );
    },
    async obtener(id) {
      const filas = datos('leer', await t().select(`${COLUMNAS_DETALLE},clave_envio,borrador_id`).eq('id', id).limit(1));
      return filas[0] || null;
    },
    async estadoDe(id) {
      const filas = datos('leer', await t().select('id,estado').eq('id', id).limit(1));
      return filas[0] || null;
    },
    async porClave(clave) {
      const filas = datos('leer', await t().select(COLUMNAS_LISTA).eq('clave', clave).limit(1));
      return filas[0] || null;
    },
    async cuantosAbiertos() {
      return datos('contar', await t().select('id').in('estado', ESTADOS_ABIERTOS).limit(MAX_PENDIENTES + 1)).length;
    },
    // Si la misma clave ya se usó (el panel reintentó tras un corte de red), devuelve el que existe.
    async crear(fila) {
      const r = await t().insert(fila).select(COLUMNAS_LISTA);
      if (r.error && r.error.code === '23505') {
        const existente = await this.porClave(fila.clave);
        if (existente) return existente;
      }
      return datos('crear', r)[0];
    },
    // Solo si sigue como se leyó (`antes`): si el programador lo tomó en el
    // medio, no se pisa lo que hizo. Devuelve la fila completa.
    async actualizarSiEditable(antes, cambios) {
      return datos(
        'editar',
        await t()
          .update({ ...cambios, actualizado: ahoraIso() })
          .eq('id', antes.id)
          .in('estado', ESTADOS_EDITABLES)
          .eq('intentos', antes.intentos)
          .eq('clave_envio', antes.clave_envio)
          .select('*'),
      );
    },
    async borrarSiEditable(id) {
      return datos('cancelar', await t().delete().eq('id', id).in('estado', ESTADOS_EDITABLES).select('id,bandeja,borrador_id'));
    },
    // «Enviar ahora» desde el panel: lo toma solo si nadie lo cambió ni lo está enviando.
    async tomarParaEnviar(fila) {
      const filas = datos(
        'tomar',
        await t()
          .update({ ...camposTomado(), actualizado: ahoraIso() })
          .eq('id', fila.id)
          .in('estado', ESTADOS_EDITABLES)
          .eq('clave_envio', fila.clave_envio)
          .select('*'),
      );
      return filas[0] || null;
    },
    // Programador: toma los vencidos (solo con la clave de servicio).
    async tomarVencidos(limite) {
      const r = await supa.rpc('correo_tomar_programados', { limite });
      return datos('tomar vencidos', r) || [];
    },
    // Resultado de un envío. Solo cambia la fila si sigue tomada por este intento.
    async marcar(fila, cambios) {
      return datos(
        'marcar',
        await t()
          .update({ ...cambios, actualizado: ahoraIso() })
          .eq('id', fila.id)
          .eq('estado', 'enviando')
          .eq('intentos', fila.intentos)
          .select('id'),
      );
    },
    async guardarBorrador(fila, borradorId) {
      datos(
        'borrador',
        await t().update({ borrador_id: borradorId }).eq('id', fila.id).eq('estado', 'enviando').select('id'),
      );
    },
  };
}

function proximaMedianocheUtc(ahora) {
  const d = new Date(ahora);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

// Qué hacer cuando Resend no envió el correo.
//   reintentar: vuelve a «pendiente» para `siguiente`; sinContar: no gasta intento;
//   pausar: el programador deja el resto del lote para después;
//   borradorPerdido/claveNueva: el borrador de Resend ya no existe y hay que crear otro;
//   motivo: lo que se muestra si al final no sale (se agotaron los intentos).
function clasificarError(err, { fila, fase, ahora }) {
  const nombre = err && err.name;
  const esperaMin = ESPERAS_MIN[Math.max(1, fila.intentos) - 1] ?? 60;
  const en = (ms) => new Date(ms).toISOString();
  const conEspera = (motivo) => ({
    reintentar: true,
    siguiente: en(ahora + esperaMin * 60_000),
    mensaje: `${motivo} Se reintenta más tarde.`,
    motivo,
  });

  switch (nombre) {
    case 'daily_quota_exceeded':
      return {
        reintentar: true,
        sinContar: true,
        pausar: true,
        siguiente: en(proximaMedianocheUtc(ahora) + 2 * 60_000),
        mensaje: 'Se alcanzó el límite diario de correos de Resend. Sale cuando se reinicie el cupo, a las 7:00 p. m. (hora de Colombia).',
      };
    case 'rate_limit_exceeded':
    case 'concurrent_idempotent_requests':
      return {
        reintentar: true,
        sinContar: true,
        pausar: true,
        siguiente: en(ahora + 60_000),
        mensaje: 'Resend pidió esperar un momento. Se reintenta en un minuto.',
      };
    case 'resource_locked':
      return {
        reintentar: true,
        sinContar: true,
        siguiente: en(ahora + 60_000),
        mensaje: 'Resend estaba ocupado con este correo. Se reintenta en un minuto.',
      };
    case 'monthly_quota_exceeded':
      return { reintentar: false, mensaje: 'Se alcanzó el límite mensual de correos del plan de Resend.' };
    case 'not_found':
      if (fila.modo === 'nuevo' && fase === 'envio') {
        // El borrador que se iba a enviar ya no existe en Resend: se crea otro con claves nuevas.
        return { ...conEspera('Resend no encontró el borrador del correo.'), borradorPerdido: true, claveNueva: true };
      }
      return {
        reintentar: false,
        mensaje:
          fila.modo === 'nuevo'
            ? 'Resend no encontró la bandeja (puede que se haya borrado).'
            : 'Resend no encontró el correo original o su conversación (puede que se haya borrado).',
      };
    case 'invalid_idempotent_request':
      return {
        reintentar: false,
        mensaje: 'Resend indica que este envío ya se había procesado con otro contenido. Revisa Enviados antes de volver a enviarlo.',
      };
    case 'validation_error':
    case 'invalid_parameter':
    case 'missing_required_field':
    case 'invalid_from_address':
    case 'invalid_attachment':
    case 'invalid_idempotency_key':
    case 'method_not_allowed':
    case 'invalid_access':
    case 'invalid_region':
    case 'security_error':
      return { reintentar: false, mensaje: recortar(`Resend rechazó el correo: ${(err && err.message) || nombre}`, 400) };
    case 'missing_api_key':
    case 'invalid_api_key':
    case 'restricted_api_key':
      return conEspera('La clave de API de Resend no es válida o no tiene acceso completo.');
    default: {
      const codigo = err && err.statusCode;
      // Resend responde 409 al enviar un borrador que ya salió: el correo ya se envió.
      if (fila.modo === 'nuevo' && fase === 'envio' && codigo === 409) {
        return { enviado: true, mensaje: 'Resend indicó que este correo ya se había enviado.' };
      }
      if (codigo === 429) {
        return {
          reintentar: true,
          sinContar: true,
          pausar: true,
          siguiente: en(ahora + 60_000),
          mensaje: 'Resend pidió esperar un momento. Se reintenta en un minuto.',
        };
      }
      // Rechazos: reintentar no cambia nada.
      if (codigo === 400 || codigo === 403 || codigo === 404 || codigo === 422) {
        return { reintentar: false, mensaje: recortar(`Resend rechazó el correo: ${(err && err.message) || nombre}`, 400) };
      }
      return conEspera('Resend no respondió correctamente.');
    }
  }
}

function fechaColombia(iso) {
  try {
    return new Date(iso).toLocaleString('es-CO', {
      timeZone: 'America/Bogota',
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return String(iso);
  }
}

// Aviso a Gmail cuando un programado no se pudo enviar. Como el aviso de correo
// nuevo, no copia el texto del correo: asunto, destinatario, motivo y enlace.
async function avisarFallo(fila, motivo, { r, config }) {
  if (!config.avisoPara || !config.avisoDe) return;
  const enlace = `${config.panelUrl}/admin/correo/#/b/${encodeURIComponent(fila.bandeja)}/p/${encodeURIComponent(fila.id)}`;
  const asunto = recortar(fila.asunto, 150) || '(sin asunto)';
  const para = recortar(fila.resumen_para || (fila.para || []).join(', '), 300) || '(sin destinatario)';
  const cuando = fechaColombia(fila.programado_para);
  const { error: err } = await r.emails.send(
    {
      from: config.avisoDe,
      to: [config.avisoPara],
      subject: recortar(`No se envió un correo programado: ${asunto}`, 160),
      text:
        `Un correo programado en el panel no se pudo enviar.\n\nPara: ${para}\nAsunto: ${asunto}\n` +
        `Programado para: ${cuando} (hora de Colombia)\nMotivo: ${motivo}\n\n` +
        `Sigue en la carpeta Programados, donde puedes corregirlo, reintentarlo o cancelarlo: ${enlace}\n`,
      html:
        '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#222222">' +
        '<p style="margin:0 0 12px">Un correo programado en el panel no se pudo enviar.</p>' +
        `<p style="margin:0 0 4px"><strong>Para:</strong> ${escaparHtml(para)}</p>` +
        `<p style="margin:0 0 4px"><strong>Asunto:</strong> ${escaparHtml(asunto)}</p>` +
        `<p style="margin:0 0 4px"><strong>Programado para:</strong> ${escaparHtml(cuando)} (hora de Colombia)</p>` +
        `<p style="margin:0 0 16px"><strong>Motivo:</strong> ${escaparHtml(motivo)}</p>` +
        '<p style="margin:0 0 16px">Sigue en la carpeta Programados, donde puedes corregirlo, reintentarlo o cancelarlo.</p>' +
        `<p style="margin:0"><a href="${escaparHtml(enlace)}" style="display:inline-block;padding:10px 18px;background:#0F394A;color:#ffffff;text-decoration:none;border-radius:4px">Abrir en el panel</a></p>` +
        '</div>',
    },
    // Una clave por intento (la hora en que se tomó): si el mismo correo vuelve a
    // fallar más tarde (p. ej. después de «Enviar ahora»), también avisa.
    { idempotencyKey: `fallo-${fila.clave_envio}-${Date.parse(fila.bloqueado_hasta) || fila.intentos}` },
  );
  if (err) console.error('No se pudo avisar el fallo del programado', fila.id, err.name, err.message);
}

// Envía un programado que ya está en «enviando» (lo tomó el programador o
// «Enviar ahora») y guarda el resultado. Devuelve { estado, mensaje, siguiente, pausar }.
export async function despacharFila(fila, ctx) {
  const { r, tabla, almacen } = ctx;
  const ahora = Date.now();
  const automatico = ctx.avisar !== false; // lo tomó el programador (no «Enviar ahora»)
  const primero = fila.primer_intento ? Date.parse(fila.primer_intento) : Number.NaN;
  if (automatico && fila.modo !== 'nuevo' && ahora - primero > PLAZO_REINTENTO_MS) {
    const mensaje =
      'Lleva más de un día sin poder enviarse y ya no se reintenta solo, para no arriesgar un envío doble. ' +
      'Revisa la conversación: si no está, envíalo desde aquí.';
    await tabla
      .marcar(fila, { estado: 'fallido', ultimo_error: mensaje, bloqueado_hasta: null })
      .catch((e) => console.error('No se pudo marcar como fallido', fila.id, e.message));
    await avisarFallo(fila, mensaje, ctx).catch((e) => console.error('Aviso de fallo:', e && e.message));
    return { estado: 'fallido', mensaje };
  }
  let salida;
  try {
    salida = await ejecutarEnvio(
      r,
      envioDesdeFila(fila),
      { text: fila.cuerpo_texto, html: fila.cuerpo_html },
      {
        claves: clavesDe(fila),
        borradorId: fila.borrador_id || null,
        alCrearBorrador: (borradorId) => tabla.guardarBorrador(fila, borradorId),
      },
    );
  } catch (e) {
    console.error('Programado: error al llamar a Resend', fila.id, e && e.message);
    salida = {
      resultado: { data: null, error: { name: 'application_error', message: String((e && e.message) || e), statusCode: null }, headers: null },
      borradorId: fila.borrador_id || null,
      fase: 'envio',
    };
  }
  const { resultado } = salida;
  if (resultado.headers) await guardarCabeceraCuota(almacen, resultado.headers).catch(() => {});
  const c = resultado.error ? clasificarError(resultado.error, { fila, fase: salida.fase, ahora }) : null;

  if (!c || c.enviado) {
    const enviadoId = (!c && resultado.data && resultado.data.id) || null;
    await tabla
      .marcar(fila, {
        estado: 'enviado',
        enviado_id: enviadoId,
        enviado_en: new Date().toISOString(),
        ultimo_error: c ? c.mensaje : null,
        bloqueado_hasta: null,
        borrador_id: salida.borradorId,
      })
      .catch((e) => console.error('Programado enviado pero no se pudo marcar', fila.id, e.message));
    return { estado: 'enviado', id: enviadoId };
  }

  console.warn('Programado no enviado', fila.id, resultado.error.name, resultado.error.message);
  const borrador = c.borradorPerdido ? null : salida.borradorId || fila.borrador_id || null;

  if (c.reintentar && (c.sinContar || fila.intentos < MAX_INTENTOS)) {
    const cambios = {
      estado: 'pendiente',
      siguiente_intento: c.siguiente,
      ultimo_error: c.mensaje,
      bloqueado_hasta: null,
      borrador_id: borrador,
    };
    if (c.sinContar) cambios.intentos = Math.max(0, fila.intentos - 1);
    // Resend no respondió o falló de su lado: puede que haya salido. Desde aquí
    // corre el plazo de un día (Resend rechazó sin enviar: sinContar, no corre).
    else if (!fila.primer_intento) cambios.primer_intento = new Date(ahora).toISOString();
    if (c.claveNueva) Object.assign(cambios, { clave_envio: crypto.randomUUID(), primer_intento: null });
    await tabla.marcar(fila, cambios).catch((e) => console.error('No se pudo reprogramar', fila.id, e.message));
    return { estado: 'pendiente', mensaje: c.mensaje, siguiente: c.siguiente, pausar: !!c.pausar };
  }

  const mensaje = c.reintentar ? `${c.motivo} No salió después de ${fila.intentos} intentos.` : c.mensaje;
  // El borrador de Resend se conserva: si después lo envías desde el panel, se
  // reusa con las mismas claves y no puede salir dos veces. Se borra al cancelar o editar.
  const final = { estado: 'fallido', ultimo_error: mensaje, bloqueado_hasta: null, borrador_id: borrador };
  if (c.claveNueva) Object.assign(final, { clave_envio: crypto.randomUUID(), primer_intento: null });
  await tabla.marcar(fila, final).catch((e) => console.error('No se pudo marcar como fallido', fila.id, e.message));
  // Desde «Enviar ahora» el error se ve en el panel; el aviso a Gmail es para los que fallan solos.
  if (ctx.avisar !== false) await avisarFallo(fila, mensaje, ctx).catch((e) => console.error('Aviso de fallo:', e && e.message));
  return { estado: 'fallido', mensaje };
}

// Compara el secreto sin filtrar por tiempo cuántos caracteres coinciden.
async function mismoSecreto(recibido, esperado) {
  if (typeof recibido !== 'string' || !recibido) return false;
  const cod = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', cod.encode(recibido)),
    crypto.subtle.digest('SHA-256', cod.encode(esperado)),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diferencia = 0;
  for (let i = 0; i < x.length; i++) diferencia |= x[i] ^ y[i];
  return diferencia === 0;
}

// Función correo-programador: la llama pg_cron (ver setup-correo-programados.sql).
export async function manejarProgramador(request, { config, Resend, createClient }) {
  if (request.method !== 'POST') return error('Método no permitido.', 405, { Allow: 'POST' });
  // Solo se llama de servidor a servidor: un navegador siempre manda Origin.
  if (request.headers.get('Origin')) return error('No permitido.', 403);
  if (!config.programadorSecreto || config.programadorSecreto.length < 32) return error('Programador sin configurar.', 503);
  if (!(await mismoSecreto(request.headers.get('x-programador-secreto'), config.programadorSecreto))) {
    return error('No autorizado.', 401);
  }
  if (!config.supabaseUrl || !config.supabaseServiceKey) return error('Falta la configuración de Supabase.', 503);

  const supa = createClient(config.supabaseUrl, config.supabaseServiceKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const tabla = tablaProgramados(supa);
  const ctx = { r: clienteResend(config, Resend), tabla, almacen: almacenSupabase(supa), config };
  const filas = await tabla.tomarVencidos(LOTE);
  const resultados = [];
  for (let i = 0; i < filas.length; i++) {
    const res = await despacharFila(filas[i], ctx);
    resultados.push({ id: filas[i].id, estado: res.estado });
    if (res.pausar) {
      // Cupo agotado o Resend pidió esperar: el resto del lote vuelve a la cola sin gastar intentos.
      const resto = filas.slice(i + 1);
      await Promise.all(
        resto.map((f) =>
          tabla
            .marcar(f, {
              estado: 'pendiente',
              intentos: Math.max(0, f.intentos - 1),
              siguiente_intento: res.siguiente,
              ultimo_error: res.mensaje,
              bloqueado_hasta: null,
            })
            .catch((e) => console.error('No se pudo devolver a la cola', f.id, e.message)),
        ),
      );
      for (const f of resto) resultados.push({ id: f.id, estado: 'pendiente' });
      break;
    }
  }
  return json({ ok: true, enviados: resultados.filter((x) => x.estado === 'enviado').length, resultados });
}
