// Notas del cliente en su estrategia: validación y el correo de aviso al equipo.
// Sin dependencias de Deno ni de red, para probarlo con Node.

// Secciones en las que se puede dejar una nota (las de assets/js/estrategia-render.js;
// presupuesto es la Inversión de las estrategias escritas a mano antes de la IA).
export const SECCIONES = {
  resumen: 'Resumen ejecutivo',
  partida: 'Punto de partida',
  objetivo: 'Objetivo del mes',
  inversion: 'Inversión',
  presupuesto: 'Inversión',
  metas: 'Metas del mes',
  publicos: 'Públicos',
  campanas: 'Campañas',
  creativos: 'Creativos',
  calendario: 'Calendario',
  pruebas: 'Pruebas del mes',
  optimizacion: 'Cómo vamos a optimizar',
  necesitamos: 'Lo que necesitamos',
};

export const MAX_TEXTO = 2000;
// Notas por cliente en 24 horas: cada una manda un correo y gasta cupo de Resend.
export const LIMITE_DIA = 20;

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

export function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

// Texto de la nota: saltos de línea normales, sin caracteres de control, sin
// espacios sobrantes al principio y al final.
export function limpiarTexto(v) {
  if (typeof v !== 'string') return '';
  return v.replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Lo que el navegador envía → { estrategiaId, seccion, texto } o { error }.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function validar(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Cuerpo inválido.' };
  const estrategiaId = typeof body.estrategia_id === 'string' ? body.estrategia_id.trim() : '';
  const seccion = typeof body.seccion === 'string' ? body.seccion.trim() : '';
  const texto = limpiarTexto(body.texto);
  if (!UUID.test(estrategiaId)) return { error: 'No encontramos esa estrategia.' };
  if (!Object.prototype.hasOwnProperty.call(SECCIONES, seccion)) return { error: 'Sección no válida.' };
  if (!texto) return { error: 'Escribe tu nota.' };
  if (texto.length > MAX_TEXTO) return { error: `La nota es muy larga (máximo ${MAX_TEXTO} caracteres).` };
  return { estrategiaId: estrategiaId.toLowerCase(), seccion, texto };
}

// '2027-01-01' → 'Enero 2027'
export function mesTexto(mes) {
  const m = /^(\d{4})-(\d{2})/.exec(String(mes || ''));
  if (!m || !MESES[+m[2] - 1]) return '';
  const n = MESES[+m[2] - 1];
  return n.charAt(0).toUpperCase() + n.slice(1) + ' ' + m[1];
}

// Una línea, sin saltos (va en el asunto) y de largo razonable.
function linea(s, max) {
  return String(s == null ? '' : s).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, max);
}

// Correo al equipo. Todo lo que escribió el cliente va escapado.
export function correoNota({ cliente, email, mes, seccion, texto, enlace }) {
  const nombre = linea(cliente, 120) || linea(email, 254) || 'Un cliente';
  const mesTxt = mesTexto(mes);
  const secTxt = SECCIONES[seccion] || seccion;
  const subject = `Nota de ${nombre} en su estrategia${mesTxt ? ' de ' + mesTxt : ''} · ${secTxt}`;
  const parrafos = esc(texto).split(/\n{2,}/).map((p) => `<p style="margin:0 0 10px">${p.replace(/\n/g, '<br>')}</p>`).join('');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#e8eaef;background:#0a0a0a;padding:22px">
<p style="margin:0 0 6px;font-size:12px;letter-spacing:2px;text-transform:uppercase;color:#59a8c4">Nota en la estrategia</p>
<p style="margin:0 0 16px;font-size:18px;font-weight:bold">${esc(nombre)}</p>
<p style="margin:0 0 4px"><strong>Estrategia:</strong> ${esc(mesTxt || mes)}</p>
<p style="margin:0 0 4px"><strong>Sección:</strong> ${esc(secTxt)}</p>
${email ? `<p style="margin:0 0 16px"><strong>Correo:</strong> ${esc(email)}</p>` : ''}
<div style="border-left:3px solid #59a8c4;padding:10px 14px;margin:0 0 18px;background:#141820">${parrafos}</div>
<p style="margin:0"><a href="${esc(enlace)}" style="color:#59a8c4">Verla en Gestión y marcarla como vista</a></p>
</div>`;
  const text = [
    `Nota de ${nombre} en su estrategia${mesTxt ? ' de ' + mesTxt : ''}`,
    `Sección: ${secTxt}`,
    ...(email ? [`Correo: ${email}`] : []),
    '',
    texto,
    '',
    `Verla en Gestión: ${enlace}`,
  ].join('\n');
  return { subject, html, text };
}
