// Rutas de la API del panel. Llegan aquí solo después de comprobar la sesión
// del administrador (ver servidor.js).

import { ErrorUsuario, ejecutarEnvio, id, validarEnvio } from './envio.js';
import { FIRMA_POR_DEFECTO, armarCuerpo, validarFirma } from './firma.js';
import { error, json, leerJson } from './http.js';
import {
  MAX_PENDIENTES,
  camposContenido,
  camposTomado,
  despacharFila,
  idProgramado,
  leerProgramacion,
  nuevaFila,
  resumenFila,
  resumenPara,
  tablaProgramados,
} from './programados.js';
import { clienteResend, errorResend, guardarCabeceraCuota, usoDiario } from './resend.js';

export { ErrorUsuario };

const CARPETAS = ['inbox', 'sent', 'archive', 'spam', 'trash'];
const CARPETAS_DESTINO = ['inbox', 'archive', 'spam', 'trash'];
const RE_CLAVE = /^[A-Za-z0-9-]{8,64}$/;
// Lo que define el correo que recibe la persona: si no cambia al editar un
// programado, se conservan sus claves de Resend.
const CAMPOS_ENVIO = ['para', 'cc', 'cco', 'asunto', 'cuerpo_texto', 'cuerpo_html'];

// Ajuste de avisos guardado en la tabla; sin fila, los avisos están activos.
export async function avisosActivos(almacen) {
  const v = await almacen.leer('avisos');
  return !(v && v.activos === false);
}

// `Resend`: clase del SDK. `almacen`: ajustes en Supabase. `db`: cliente de
// supabase-js con la clave de servicio (los programados). Solo se llega aquí
// después de comprobar que es el administrador (servidor.js).
export function crearApi({ config, Resend, almacen, db }) {
  const resend = () => clienteResend(config, Resend);
  const programados = () => tablaProgramados(db);

  async function leerFirma() {
    const v = await almacen.leer('firma');
    return v && typeof v === 'object' ? { ...FIRMA_POR_DEFECTO, ...v } : { ...FIRMA_POR_DEFECTO };
  }

  // Borra un borrador que quedó en Resend de un programado (si falla, no importa).
  async function quitarBorrador(bandeja, borradorId) {
    if (!borradorId) return;
    try {
      await resend().inboxes.drafts.remove({ inboxId: bandeja, draftId: borradorId });
    } catch {
      /* queda un borrador suelto en Resend; no afecta el envío */
    }
  }

  // Cuántos programados abiertos hay por bandeja. Si la tabla no responde, el
  // resto del panel sigue funcionando sin el contador.
  async function contadoresProgramados() {
    try {
      const cuenta = {};
      for (const f of await programados().abiertos()) {
        const c = (cuenta[f.bandeja] ||= { pendientes: 0, fallidos: 0 });
        if (f.estado === 'fallido') c.fallidos++;
        else c.pendientes++;
      }
      return cuenta;
    } catch {
      return null;
    }
  }

  async function bandejas() {
    const [{ data, error: err }, cuenta] = await Promise.all([resend().inboxes.list({ limit: 100 }), contadoresProgramados()]);
    if (err) return errorResend(err);
    return json({
      bandejas: data.data.map((b) => ({
        id: b.id,
        direccion: b.email_address,
        nombre: b.name,
        no_leidos: b.unread,
        programados: cuenta ? cuenta[b.id] || { pendientes: 0, fallidos: 0 } : null,
      })),
    });
  }

  async function hilos(url) {
    const p = url.searchParams;
    const inboxId = id(p.get('bandeja'), 'bandeja');
    const carpeta = p.get('carpeta') || 'inbox';
    if (!CARPETAS.includes(carpeta)) throw new ErrorUsuario('Carpeta inválida.');
    const q = (p.get('q') || '').trim();
    if (q.length > 256) throw new ErrorUsuario('La búsqueda es demasiado larga.');
    const opciones = { inboxId, folders: [carpeta], limit: 25 };
    if (p.get('despues')) opciones.after = id(p.get('despues'), 'página');

    const r = resend();
    const { data, error: err } = q
      ? await r.inboxes.threads.search({ ...opciones, query: q })
      : await r.inboxes.threads.list(opciones);
    if (err) return errorResend(err);
    return json({ hilos: data.data, hay_mas: data.has_more });
  }

  async function hilo(url) {
    const inboxId = id(url.searchParams.get('bandeja'), 'bandeja');
    const threadId = id(url.searchParams.get('id'), 'hilo');
    const r = resend();

    const [resumen, primera, prog] = await Promise.all([
      r.inboxes.threads.get({ inboxId, threadId }),
      r.inboxes.threads.emails.list({ inboxId, threadId, limit: 100 }),
      // Respuestas o reenvíos programados de este hilo (si la tabla falla, el hilo se muestra igual).
      programados().porHilo(inboxId, threadId).catch(() => []),
    ]);
    if (resumen.error) return errorResend(resumen.error);
    if (primera.error) return errorResend(primera.error);

    const correos = [...primera.data.data];
    let hayMas = primera.data.has_more;
    for (let pagina = 1; hayMas && pagina < 5 && correos.length; pagina++) {
      const sig = await r.inboxes.threads.emails.list({
        inboxId,
        threadId,
        limit: 100,
        after: correos[correos.length - 1].id,
      });
      if (sig.error) return errorResend(sig.error);
      correos.push(...sig.data.data);
      hayMas = sig.data.has_more;
    }
    return json({ hilo: resumen.data, correos, incompleto: hayMas, programados: prog });
  }

  async function cambiarEstado(request) {
    const d = await leerJson(request);
    const inboxId = id(d.bandeja, 'bandeja');
    const threadId = id(d.id, 'hilo');
    const cambios = {};
    if (typeof d.leido === 'boolean') cambios.read = d.leido;
    if (d.carpeta != null) {
      if (!CARPETAS_DESTINO.includes(d.carpeta)) throw new ErrorUsuario('Carpeta de destino inválida.');
      cambios.folder = d.carpeta;
    }
    if (!Object.keys(cambios).length) throw new ErrorUsuario('No hay cambios que aplicar.');

    const { data, error: err } = await resend().inboxes.threads.update({ inboxId, threadId, ...cambios });
    if (err) return errorResend(err);
    return json({ ok: true, hilo: data });
  }

  // Un programado que ya no se puede cambiar. `programado` le dice al panel que
  // cierre la ventana y muestre cómo quedó.
  function yaNoEditable(estado, pid) {
    return new ErrorUsuario(
      estado === 'enviado'
        ? 'Este correo programado ya se envió. Míralo en Enviados o en su conversación.'
        : 'Este correo programado se está enviando en este momento; ya no se puede cambiar.',
      409,
      { programado: estado === 'enviado' ? 'enviado' : 'enviando', id: pid },
    );
  }

  // Envía ahora o, con `programar` (fecha ISO), lo deja programado.
  // `clave` la crea el panel al abrir la ventana. Con `programado_id` el correo
  // viene de editar un programado. Si ya hay un programado con esa clave, el
  // panel reintentó tras un corte de red (quizá con el otro botón o con cambios):
  // también es una edición de ese programado. Así nunca quedan dos.
  async function enviar(request) {
    const d = await leerJson(request, 300_000);
    const envio = validarEnvio(d);
    const clave = typeof d.clave === 'string' && RE_CLAVE.test(d.clave) ? d.clave : null;
    if (!clave) throw new ErrorUsuario('Falta la clave de envío. Recarga la página.');
    let programadoId = d.programado_id == null || d.programado_id === '' ? null : idProgramado(d.programado_id);
    const programarlo = d.programar != null && d.programar !== '';
    if (!programadoId) {
      // Si la tabla no responde, un envío inmediato sale igual (lo normal es que no haya ninguno).
      const previo = await programados()
        .porClave(clave)
        .catch((e) => {
          if (programarlo) throw e;
          return null;
        });
      if (previo) programadoId = previo.id;
    }
    if (programarlo) return programar(envio, d, clave, programadoId);
    if (!programadoId) return enviarYa(envio, clave);

    // «Enviar» al editar un programado: se guardan los cambios y sale ya desde su
    // fila, como «Enviar ahora». Si Resend falla, queda guardado con el texto nuevo
    // y se reintenta solo (con las mismas claves) o queda «No se envió».
    const tomada = await editarProgramado(programadoId, envio, d, { enviarYa: true });
    if (!tomada) return enviarYa(envio, clave); // ya no existe (se canceló en otra pestaña): sale como un correo normal
    return despacharAhora(tomada, programados());
  }

  async function enviarYa(envio, clave) {
    const firma = envio.firma ? await leerFirma() : null;
    const cuerpo = armarCuerpo({ mensaje: envio.mensaje, firma, cita: envio.cita });
    const r = resend();
    const claves = envio.modo === 'nuevo' ? { borrador: `borrador-${clave}`, envio: `envio-${clave}` } : { envio: clave };
    const { resultado, borradorId, fase } = await ejecutarEnvio(r, envio, cuerpo, { claves });
    if (fase === 'borrador') return errorResend(resultado.error);
    if (resultado.error && borradorId) {
      // Se deja limpio: si no salió, se borra el borrador para no acumularlos.
      await r.inboxes.drafts.remove({ inboxId: envio.inboxId, draftId: borradorId }).catch(() => {});
    }
    if (resultado.headers) await guardarCabeceraCuota(almacen, resultado.headers).catch(() => {});
    if (resultado.error) return errorResend(resultado.error);
    return json({ ok: true, id: resultado.data && resultado.data.id });
  }

  // Cuerpo final de un programado. La firma se agrega ahora: el correo sale como
  // se ve hoy aunque después cambies la firma.
  async function armar(envio, d) {
    const firma = envio.firma ? await leerFirma() : null;
    const cuerpo = armarCuerpo({ mensaje: envio.mensaje, firma, cita: envio.cita });
    return camposContenido(envio, cuerpo, resumenPara(envio, d.para_texto));
  }

  // Guarda los cambios de un programado que todavía no salió: para la hora
  // `cuando` o, con `enviarYa`, tomado para enviarlo en seguida. Si lo que recibe
  // la persona quedó igual (solo cambió la hora, o el panel reintentó tras un
  // corte de red), conserva las claves de Resend y el borrador: si un intento
  // anterior llegó a salir, Resend no lo manda dos veces.
  // Devuelve la fila completa, o null si ya no existe.
  async function editarProgramado(programadoId, envio, d, { cuando = null, enviarYa = false }) {
    const tabla = programados();
    const antes = await tabla.obtener(programadoId);
    if (!antes) return null;
    if (antes.estado !== 'pendiente' && antes.estado !== 'fallido') throw yaNoEditable(antes.estado, antes.id);
    if (antes.bandeja !== envio.inboxId || antes.modo !== envio.modo || antes.hilo !== envio.hilo || antes.correo !== envio.correo) {
      throw new ErrorUsuario('Ese cambio no se puede hacer en un correo programado. Cancélalo y crea otro.');
    }
    const contenido = await armar(envio, d);
    const igual = CAMPOS_ENVIO.every((k) => JSON.stringify(antes[k] ?? null) === JSON.stringify(contenido[k] ?? null));
    const hora = (cuando || new Date()).toISOString();
    const cambios = {
      ...contenido,
      programado_para: hora,
      siguiente_intento: hora,
      ultimo_error: null,
      ...(enviarYa ? camposTomado() : { estado: 'pendiente', intentos: 0, primer_intento: null, bloqueado_hasta: null }),
    };
    // Contenido nuevo, claves de idempotencia nuevas (y el borrador anterior de Resend sobra).
    if (!igual) Object.assign(cambios, { clave_envio: crypto.randomUUID(), borrador_id: null });
    const editados = await tabla.actualizarSiEditable(antes, cambios);
    if (!editados.length) {
      const actual = await tabla.estadoDe(programadoId);
      if (!actual) return null;
      if (actual.estado !== 'pendiente' && actual.estado !== 'fallido') throw yaNoEditable(actual.estado, actual.id);
      throw new ErrorUsuario('Se intentó enviar este correo mientras lo editabas. Vuelve a intentarlo.', 409);
    }
    if (!igual) await quitarBorrador(antes.bandeja, antes.borrador_id);
    return editados[0];
  }

  async function programar(envio, d, clave, programadoId) {
    const cuando = leerProgramacion(d.programar);
    if (programadoId) {
      const editado = await editarProgramado(programadoId, envio, d, { cuando });
      if (!editado) throw new ErrorUsuario('Este correo programado ya no existe (puede que se haya cancelado).', 404, { programado: 'borrado' });
      return json({ ok: true, programado: resumenFila(editado) });
    }
    const tabla = programados();
    if ((await tabla.cuantosAbiertos()) >= MAX_PENDIENTES) {
      throw new ErrorUsuario(
        `Ya hay ${MAX_PENDIENTES} correos programados. Envía o cancela alguno antes de programar otro.`,
        409,
      );
    }
    const contenido = await armar(envio, d);
    const creado = await tabla.crear(nuevaFila({ envio, contenido, cuando, clave }));
    return json({ ok: true, programado: creado });
  }

  // Envía ya un programado tomado (camposTomado). Si no sale, queda guardado:
  // `programado: 'guardado'` le dice al panel que muestre cómo quedó.
  async function despacharAhora(tomada, tabla) {
    const res = await despacharFila(tomada, { r: resend(), tabla, almacen, config, avisar: false });
    if (res.estado === 'enviado') return json({ ok: true, estado: 'enviado', id: res.id });
    // pendiente: se reintenta solo (el mensaje dice cuándo); fallido: queda «No se envió».
    return json(
      { error: `No se pudo enviar ahora. ${res.mensaje}`, programado: 'guardado', id: tomada.id },
      res.estado === 'pendiente' ? 503 : 502,
    );
  }

  async function listarProgramados(url) {
    const inboxId = id(url.searchParams.get('bandeja'), 'bandeja');
    return json({ programados: await programados().listar(inboxId) });
  }

  async function verProgramado(url) {
    const fila = await programados().obtener(idProgramado(url.searchParams.get('id')));
    if (!fila) throw new ErrorUsuario('Este correo programado ya no existe (puede que ya se haya enviado o cancelado).', 404);
    const { clave_envio: _clave, borrador_id: _borrador, ...visible } = fila;
    return json({ programado: visible });
  }

  async function cancelarProgramado(request) {
    const d = await leerJson(request, 1_000);
    const pid = idProgramado(d.id);
    const tabla = programados();
    const borrados = await tabla.borrarSiEditable(pid);
    if (!borrados.length) {
      const actual = await tabla.estadoDe(pid);
      if (actual) throw yaNoEditable(actual.estado, actual.id);
      return json({ ok: true }); // ya no estaba
    }
    await quitarBorrador(borrados[0].bandeja, borrados[0].borrador_id);
    return json({ ok: true });
  }

  // «Enviar ahora» de un programado, sin esperar a su hora.
  async function enviarProgramadoAhora(request) {
    const d = await leerJson(request, 1_000);
    const pid = idProgramado(d.id);
    const tabla = programados();
    const fila = await tabla.obtener(pid);
    if (!fila) throw new ErrorUsuario('Este correo programado ya no existe (puede que ya se haya enviado o cancelado).', 404);
    if (fila.estado !== 'pendiente' && fila.estado !== 'fallido') throw yaNoEditable(fila.estado, fila.id);
    const tomada = await tabla.tomarParaEnviar(fila);
    if (!tomada) throw new ErrorUsuario('El correo cambió mientras tanto. Recarga e inténtalo de nuevo.', 409);
    return despacharAhora(tomada, tabla);
  }

  // Devuelve el enlace de descarga (temporal, de Resend). El panel lo abre en
  // una pestaña nueva: la descarga no pasa por aquí.
  async function adjunto(url) {
    const p = url.searchParams;
    const emailId = id(p.get('correo'), 'correo');
    const attId = id(p.get('id'), 'adjunto');
    const direccion = p.get('dir') === 'outbound' ? 'outbound' : 'inbound';
    const r = resend();
    // Inboxes no documenta la descarga de adjuntos. Se usan los endpoints
    // documentados de correos recibidos / enviados con el id del mensaje.
    const { data, error: err } =
      direccion === 'inbound'
        ? await r.emails.receiving.attachments.get({ emailId, id: attId })
        : await r.emails.attachments.get({ emailId, id: attId });
    if (err || !data || !data.download_url) {
      if (err) console.error('Adjunto no disponible', err.name, err.message);
      return error('No se pudo obtener el adjunto desde Resend. Ábrelo desde el panel de Resend (Emails → Receiving).', 502);
    }
    let destino;
    try {
      destino = new URL(data.download_url);
    } catch {
      destino = null;
    }
    if (!destino || destino.protocol !== 'https:') return error('Enlace de descarga inválido.', 502);
    return json({ url: destino.toString() });
  }

  async function uso() {
    return json(await usoDiario(config, resend(), almacen));
  }

  async function ajustes() {
    const [firma, avisos] = await Promise.all([leerFirma(), avisosActivos(almacen)]);
    return json({ firma, avisos });
  }

  async function guardarFirma(request) {
    const d = await leerJson(request, 5_000);
    let firma;
    try {
      firma = validarFirma(d);
    } catch (e) {
      throw new ErrorUsuario(e.message);
    }
    await almacen.guardar('firma', firma);
    return json({ ok: true, firma });
  }

  async function guardarAvisos(request) {
    const d = await leerJson(request, 1_000);
    if (typeof d.activos !== 'boolean') throw new ErrorUsuario('Valor inválido para los avisos.');
    await almacen.guardar('avisos', { activos: d.activos });
    return json({ ok: true, avisos: d.activos });
  }

  const RUTAS = {
    'GET /bandejas': () => bandejas(),
    'GET /hilos': (req, url) => hilos(url),
    'GET /hilo': (req, url) => hilo(url),
    'POST /hilo/estado': (req) => cambiarEstado(req),
    'POST /enviar': (req) => enviar(req),
    'GET /programados': (req, url) => listarProgramados(url),
    'GET /programado': (req, url) => verProgramado(url),
    'POST /programado/cancelar': (req) => cancelarProgramado(req),
    'POST /programado/enviar': (req) => enviarProgramadoAhora(req),
    'GET /adjunto': (req, url) => adjunto(url),
    'GET /uso': () => uso(),
    'GET /ajustes': () => ajustes(),
    'POST /firma': (req) => guardarFirma(req),
    'POST /avisos': (req) => guardarAvisos(req),
  };

  return async function manejarApi(request, ruta, url) {
    const manejador = RUTAS[`${request.method} ${ruta}`];
    if (!manejador) return error('Ruta no encontrada.', 404);
    try {
      return await manejador(request, url);
    } catch (e) {
      if (e instanceof ErrorUsuario || (e && e.estado)) return json({ ...(e.datos || {}), error: e.message }, e.estado || 400);
      throw e;
    }
  };
}
