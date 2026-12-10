// Validación y envío de un correo del panel (nuevo, respuesta o reenvío) por
// Resend Inboxes. Lo usan el envío inmediato (api.js) y los correos
// programados (programados.js), así los dos salen exactamente igual.

export const MODOS = ['nuevo', 'responder', 'responder_todos', 'reenviar'];
export const MAX_DESTINATARIOS = 10; // sin envíos masivos
const RE_ID = /^[A-Za-z0-9_-]{1,100}$/;
const RE_CORREO =
  /^[^\s@<>()",;:\\[\]]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export class ErrorUsuario extends Error {
  // `datos`: campos que van junto al error en la respuesta, para el panel
  // (p. ej. { programado: 'enviado', id }).
  constructor(mensaje, estado = 400, datos = null) {
    super(mensaje);
    this.estado = estado;
    this.datos = datos;
  }
}

// Postgres no guarda el carácter nulo ni medio emoji (un sustituto UTF-16
// suelto): se quitan para que el correo también se pueda programar.
export function bienFormado(s) {
  return s.replace(/\u0000/g, '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�');
}

export function id(valor, nombre) {
  if (typeof valor !== 'string' || !RE_ID.test(valor)) throw new ErrorUsuario(`Identificador inválido: ${nombre}.`);
  return valor;
}

export function listaCorreos(valor, campo) {
  if (valor == null || valor === '') return [];
  const partes = (Array.isArray(valor) ? valor : String(valor).split(/[,;\n]/))
    .map((s) => String(s).trim())
    .filter(Boolean);
  const vistos = new Set();
  const lista = [];
  for (const p of partes) {
    if (p.length > 254 || !RE_CORREO.test(p)) throw new ErrorUsuario(`Dirección no válida en ${campo}: ${p}`);
    const clave = p.toLowerCase();
    if (!vistos.has(clave)) {
      vistos.add(clave);
      lista.push(p);
    }
  }
  return lista;
}

export function texto(valor, max, campo) {
  if (valor == null) return '';
  if (typeof valor !== 'string') throw new ErrorUsuario(`Campo inválido: ${campo}.`);
  if (valor.length > max) throw new ErrorUsuario(`El campo «${campo}» es demasiado largo.`);
  return bienFormado(valor);
}

export const esRespuesta = (modo) => modo === 'responder' || modo === 'responder_todos';

// Valida lo que llega del panel y lo deja listo para enviar. No lee la firma ni
// llama a Resend. En las respuestas Resend fija el destinatario, así que `para`
// no se usa para enviar (el panel lo manda vacío).
export function validarEnvio(d) {
  const modo = d.modo;
  if (!MODOS.includes(modo)) throw new ErrorUsuario('Tipo de envío inválido.');
  const inboxId = id(d.bandeja, 'bandeja');
  const para = listaCorreos(d.para, 'Para');
  const cc = listaCorreos(d.cc, 'CC');
  const cco = listaCorreos(d.cco, 'CCO');
  const asunto = texto(d.asunto, 300, 'Asunto').replace(/[\r\n\t]+/g, ' ').trim();
  const mensaje = texto(d.mensaje, 50_000, 'Mensaje');
  if (!mensaje.trim()) throw new ErrorUsuario('Escribe un mensaje.');
  if (para.length + cc.length + cco.length > MAX_DESTINATARIOS) {
    throw new ErrorUsuario(`Máximo ${MAX_DESTINATARIOS} destinatarios por correo. Este panel no hace envíos masivos.`);
  }

  let cita = null;
  if (d.cita && typeof d.cita === 'object' && esRespuesta(modo)) {
    cita = { encabezado: texto(d.cita.encabezado, 300, 'cita'), texto: texto(d.cita.texto, 20_000, 'cita') };
  }
  const envio = { modo, inboxId, para, cc, cco, asunto, mensaje, firma: d.firma !== false, cita, hilo: null, correo: null };

  if (modo === 'nuevo') {
    if (!para.length) throw new ErrorUsuario('Agrega al menos un destinatario en Para.');
    if (!asunto) throw new ErrorUsuario('Escribe un asunto.');
  } else {
    envio.hilo = id(d.hilo, 'hilo');
    envio.correo = id(d.correo, 'correo');
    if (modo === 'reenviar' && !para.length) throw new ErrorUsuario('Agrega al menos un destinatario en Para.');
  }
  return envio;
}

// Envía `envio` (de validarEnvio) con el cuerpo ya armado ({ text, html }).
//   claves.borrador / claves.envio: claves de idempotencia. El correo nuevo usa
//     las dos (crear el borrador y enviarlo); respuestas y reenvíos, solo envio.
//   borradorId: borrador creado en un intento anterior (programados); se envía ese.
//   alCrearBorrador(id): se llama al crear el borrador (programados lo guarda).
// Devuelve { resultado, borradorId, fase }: `resultado` es la respuesta del SDK
// ({ data, error, headers }) y `fase` dice si falló al crear el borrador.
export async function ejecutarEnvio(r, envio, cuerpo, { claves, borradorId = null, alCrearBorrador = null }) {
  const { inboxId, modo } = envio;
  const extra = {};
  if (envio.cc.length) extra.cc = envio.cc;
  if (envio.cco.length) extra.bcc = envio.cco;
  const { text, html } = cuerpo;

  if (modo === 'nuevo') {
    let draftId = borradorId;
    if (!draftId) {
      const borrador = await r.inboxes.drafts.create(
        { inboxId, to: envio.para, subject: envio.asunto, text, html, ...extra },
        { idempotencyKey: claves.borrador },
      );
      if (borrador.error) return { resultado: borrador, borradorId: null, fase: 'borrador' };
      draftId = borrador.data.id;
      if (alCrearBorrador) {
        try {
          await alCrearBorrador(draftId);
        } catch (e) {
          // Si no se guardó, el próximo intento usa la misma clave y Resend devuelve el mismo borrador.
          console.warn('No se guardó el id del borrador:', e && e.message);
        }
      }
    }
    const resultado = await r.inboxes.drafts.send({ inboxId, draftId }, { idempotencyKey: claves.envio });
    return { resultado, borradorId: draftId, fase: 'envio' };
  }

  const comun = {
    inboxId,
    threadId: envio.hilo,
    emailId: envio.correo,
    text,
    html,
    ...(envio.asunto ? { subject: envio.asunto } : {}),
    ...extra,
  };
  const resultado =
    modo === 'reenviar'
      ? await r.inboxes.threads.emails.forward({ ...comun, to: envio.para }, { idempotencyKey: claves.envio })
      : // En las respuestas el destinatario lo fija Resend (el remitente y, con
        // «responder a todos», los demás). Resend agrega In-Reply-To y References,
        // así la respuesta queda en el mismo hilo.
        await r.inboxes.threads.emails.reply(
          { ...comun, replyAll: modo === 'responder_todos' },
          { idempotencyKey: claves.envio },
        );
  return { resultado, borradorId: null, fase: 'envio' };
}
