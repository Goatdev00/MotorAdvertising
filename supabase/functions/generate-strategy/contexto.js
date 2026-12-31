// Estrategia mensual de pauta: lo que la IA recibe (apuntes, plan, semanas del
// mes, estrategia e informe anteriores) y la limpieza de lo que devuelve.
//
// JavaScript puro (sin Deno ni Supabase) para poder probarlo con Node.

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

// Hasta cuántos meses atrás se busca la estrategia anterior.
export const MESES_ATRAS_MAX = 3;

// Apuntes que escribe el equipo en Gestión, con su título y su largo máximo
// (los mismos límites de supabase/setup-estrategias.sql).
export const APUNTES = [
  { campo: 'objetivo', titulo: 'Objetivo del mes', max: 2000 },
  { campo: 'presupuesto', titulo: 'Inversión', max: 2000 },
  { campo: 'metas', titulo: 'Metas', max: 2000 },
  { campo: 'campanas', titulo: 'Campañas y públicos', max: 6000 },
  { campo: 'creativos', titulo: 'Creativos', max: 8000 },
  { campo: 'calendario', titulo: 'Calendario', max: 4000 },
  { campo: 'ideas', titulo: 'Ideas sueltas y contexto', max: 8000 },
];

// Lo que incluye cada plan (debe coincidir con /paginas/planes/ y con el
// catálogo de /paginas/perfil/). Sirve para que la estrategia no prometa
// servicios que el cliente no tiene contratados.
export const PLANES = {
  mkt_inicial: { nombre: 'Marketing Inicial', incluye: ['Campañas en Meta Ads', 'Segmentación y remarketing', 'Creativos publicitarios', 'Optimización de CPL, CTR y CPA', 'Reporte mensual de resultados'] },
  mkt_crecimiento: { nombre: 'Marketing Crecimiento', incluye: ['Todo lo de Marketing Inicial', 'Google Ads (búsqueda y display)', 'A/B testing de creativos y copies', 'Estrategia de contenido', 'Trazabilidad de leads', 'Reporte quincenal'] },
  mkt_elite: { nombre: 'Marketing Elite', incluye: ['Todo lo de Marketing Crecimiento', 'Embudos y landing pages de conversión', 'Automatizaciones de seguimiento (email + WhatsApp)', 'Dashboard de resultados en tiempo real', 'Reunión estratégica mensual', 'Soporte prioritario'] },
  webs_inicial: { nombre: 'Webs Inicial', incluye: ['Sitio web (sin servicio de pauta en el plan)'] },
  webs_crecimiento: { nombre: 'Webs Crecimiento', incluye: ['Sitio web (sin servicio de pauta en el plan)'] },
  webs_elite: { nombre: 'Webs Elite', incluye: ['Sitio web (sin servicio de pauta en el plan)'] },
};

/* ── Meses ───────────────────────────────────────────────────────────────── */

// '2027-01-01' → true
export function mesValido(mes) {
  const m = /^(\d{4})-(\d{2})-01$/.exec(String(mes ?? ''));
  return !!m && +m[2] >= 1 && +m[2] <= 12 && +m[1] >= 2020 && +m[1] <= 2100;
}
// '2027-01-01' → 'Enero 2027'
export function mesTexto(mes) {
  const m = /^(\d{4})-(\d{2})/.exec(String(mes ?? ''));
  if (!m) return '';
  const n = MESES[+m[2] - 1] || '';
  return n.charAt(0).toUpperCase() + n.slice(1) + ' ' + m[1];
}
function claveMes(mes) {
  const m = /^(\d{4})-(\d{2})/.exec(String(mes ?? ''));
  return m ? +m[1] * 12 + +m[2] - 1 : null;
}
// Semanas del mes para el calendario: 1–7, 8–14, 15–21 y del 22 al último día.
export function semanasDelMes(mes) {
  const y = +mes.slice(0, 4), m = +mes.slice(5, 7);
  const dias = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const nombre = MESES[m - 1];
  const semanas = [[1, 7], [8, 14], [15, 21], [22, dias]].map(([a, b], i) =>
    `Semana ${i + 1}: del ${a} al ${b} de ${nombre}`);
  return { dias, semanas: dias / 7, texto: semanas.join('; ') };
}

/* ── Texto para la IA ────────────────────────────────────────────────────── */

const corto = (v, max) => {
  if (v == null) return null;
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
};

// Apuntes limpios (solo texto, cada uno con su largo máximo).
export function limpiarApuntes(a) {
  const o = a && typeof a === 'object' ? a : {};
  const out = {};
  for (const { campo, max } of APUNTES) {
    out[campo] = typeof o[campo] === 'string' ? o[campo].replace(/\r/g, '').replace(/\s+$/, '').slice(0, max) : '';
  }
  return out;
}
export function largoApuntes(a) {
  return APUNTES.reduce((n, { campo }) => n + String(a[campo] || '').trim().length, 0);
}

export function textoApuntes(a) {
  return APUNTES.map(({ campo, titulo }) => {
    const v = String(a[campo] || '').trim();
    return `### ${titulo}\n${v || '(sin apuntes)'}`;
  }).join('\n\n');
}

export function textoPlan(plan, planStatus) {
  const p = PLANES[plan];
  if (!p) return 'PLAN CONTRATADO: no registrado. No supongas servicios que no estén en los apuntes.';
  return `PLAN CONTRATADO: ${p.nombre}${planStatus && planStatus !== 'activo' ? ` (estado: ${planStatus})` : ''}. Incluye: ${p.incluye.join('; ')}.`;
}

// El cliente puede tener un plan de Marketing y uno de Web: la estrategia se
// arma con el de Marketing; el de Web se menciona para que se sepa que su
// sitio lo hace Motor.
export function textoPlanes(perfil) {
  const mkt = textoPlan(perfil?.plan_mkt, perfil?.plan_mkt_status);
  const web = PLANES[perfil?.plan_web];
  if (!web || !String(perfil.plan_web).startsWith('webs_')) return mkt;
  const estado = perfil.plan_web_status && perfil.plan_web_status !== 'activo' ? ` (estado: ${perfil.plan_web_status})` : '';
  return mkt + `\nTAMBIÉN TIENE PLAN DE WEB: ${web.nombre}${estado}. Su sitio web lo hace Motor; ese plan no incluye pauta.`;
}

// Entre las estrategias del cliente, la del mes anterior más cercano
// (máximo MESES_ATRAS_MAX meses antes del mes que se genera). Un borrador que
// nunca se generó son solo apuntes sin revisar: no cuenta como estrategia.
export function elegirEstrategiaAnterior(filas, mes) {
  const actual = claveMes(mes);
  if (actual == null) return null;
  let mejor = null;
  for (const f of filas ?? []) {
    const c = claveMes(f?.mes);
    if (c == null || c >= actual || actual - c > MESES_ATRAS_MAX) continue;
    const generada = f.contenido && typeof f.contenido === 'object' && !Array.isArray(f.contenido);
    if (f.status !== 'publicado' && !generada) continue;
    if (!mejor || c > mejor.c) mejor = { c, f };
  }
  return mejor ? { ...mejor.f, meses_atras: actual - mejor.c } : null;
}

// Lo que la IA necesita de la estrategia anterior para darle continuidad.
export function resumenEstrategia(f) {
  const c = f.contenido && typeof f.contenido === 'object' && !Array.isArray(f.contenido) ? f.contenido : null;
  const base = {
    mes: mesTexto(f.mes),
    estado: f.status === 'publicado' ? 'publicada (la vio el cliente)' : 'borrador',
  };
  if (!c) {
    // Escrita a mano antes de la IA: sus campos.
    return {
      ...base,
      objetivo: corto(f.objetivo, 600), inversion: corto(f.presupuesto, 400), metas: corto(f.metas, 400),
      campanas: corto(f.campanas, 800), calendario: corto(f.calendario, 600),
    };
  }
  const lista = (v, mapa, max) => (Array.isArray(v) ? v.slice(0, max).map(mapa) : []);
  return {
    ...base,
    enfoque: corto(c.enfoque, 200),
    objetivo: corto(c.objetivo?.principal, 400),
    metas: lista(c.metas, (m) => ({ indicador: corto(m?.indicador, 60), meta: corto(m?.meta, 60) }), 6),
    inversion: c.inversion ? {
      total: corto(c.inversion.total, 80),
      reparto: lista(c.inversion.reparto, (r) => ({ destino: corto(r?.destino, 80), porcentaje: r?.porcentaje ?? null }), 6),
    } : null,
    campanas: lista(c.campanas, (x) => ({ nombre: corto(x?.nombre, 100), objetivo: corto(x?.objetivo, 160) }), 6),
    pruebas: lista(c.pruebas, (x) => corto(x?.que, 200), 4),
    cierre: corto(c.cierre, 500),
  };
}

export function textoEstrategiaAnterior(f, mes) {
  if (!f) {
    return `ESTRATEGIA ANTERIOR: no hay estrategia de este cliente en los ${MESES_ATRAS_MAX} meses previos a ${mesTexto(mes)}.`;
  }
  const aviso = f.meses_atras > 1 ? ` No hay del mes inmediatamente anterior: esta es de ${f.meses_atras} meses antes.` : '';
  return `ESTRATEGIA ANTERIOR (${mesTexto(f.mes)}).${aviso} Es contexto para dar continuidad: lo que se planeó entonces, no lo que pasó.\n` +
    JSON.stringify(resumenEstrategia(f));
}

/* ── Limpieza de la respuesta de la IA ───────────────────────────────────── */

function str(v, max) {
  if (typeof v === 'number' && isFinite(v)) v = String(v);
  if (typeof v !== 'string') return '';
  const s = v.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s;
}
const strNull = (v, max) => str(v, max) || null;
function arr(v, max, mapa) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const x of v) {
    const y = mapa(x);
    if (y) out.push(y);
    if (out.length >= max) break;
  }
  return out;
}
const textos = (v, max, largo) => arr(v, max, (x) => str(x, largo) || null);
const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : null);
function pct(v) {
  const n = typeof v === 'string' ? Number(v.replace('%', '').replace(',', '.').trim()) : Number(v);
  if (v === null || v === '' || !isFinite(n) || n < 0 || n > 100) return null;
  return Math.round(n * 10) / 10;
}

// Resumen ejecutivo: introducción y cuatro bloques con título, texto y puntos.
// Un texto suelto (el formato de antes) se guarda tal cual: el renderer lo
// muestra como párrafo.
const BLOQUES_RESUMEN = ['contexto', 'estrategia', 'inversion', 'resultado'];
function resumenEjecutivo(v) {
  if (typeof v === 'string') return str(v, 1500) || null;
  const r = obj(v);
  if (!r) return null;
  const out = { intro: str(r.intro, 600) };
  let alguno = !!out.intro;
  for (const k of BLOQUES_RESUMEN) {
    const b = obj(r[k]);
    const titulo = str(b?.titulo, 160), texto = str(b?.texto, 800);
    out[k] = titulo || texto ? { titulo, texto, puntos: textos(b.puntos, 3, 200) } : null;
    if (out[k]) alguno = true;
  }
  return alguno ? out : null;
}

// Deja solo la forma conocida, con largos máximos. Los avisos para el equipo
// salen aparte: no se guardan en el contenido que lee el cliente.
// Devuelve null si falta lo mínimo (objetivo y resumen o enfoque).
export function normalizar(o) {
  o = obj(o);
  if (!o) return null;
  const objetivo = obj(o.objetivo);
  const principal = str(objetivo?.principal ?? (typeof o.objetivo === 'string' ? o.objetivo : ''), 500);
  const enfoque = str(o.enfoque, 200);
  const resumen = resumenEjecutivo(o.resumen);
  if (!principal || (!enfoque && !resumen)) return null;

  const pp = obj(o.punto_de_partida);
  const punto = pp
    ? { texto: str(pp.texto, 1000), datos: arr(pp.datos, 4, (d) => { d = obj(d); const l = str(d?.label, 60), v = str(d?.valor, 60); return l && v ? { label: l, valor: v } : null; }) }
    : (typeof o.punto_de_partida === 'string' && o.punto_de_partida.trim() ? { texto: str(o.punto_de_partida, 1000), datos: [] } : null);

  const inv = obj(o.inversion);
  const inversion = inv ? {
    total: strNull(inv.total, 100),
    detalle: strNull(inv.detalle, 200),
    reparto: arr(inv.reparto, 6, (r) => {
      r = obj(r);
      const destino = str(r?.destino, 100);
      return destino ? { destino, porcentaje: pct(r.porcentaje), monto: strNull(r.monto, 60), detalle: strNull(r.detalle, 200) } : null;
    }),
    ritmo: strNull(inv.ritmo, 500),
  } : null;

  const contenido = {
    version: 2,
    enfoque,
    resumen,
    plataformas: textos(o.plataformas, 5, 40),
    punto_de_partida: punto && (punto.texto || punto.datos.length) ? punto : null,
    objetivo: { principal, secundarios: textos(objetivo?.secundarios, 3, 240) },
    metas: arr(o.metas, 6, (m) => {
      m = obj(m);
      const indicador = str(m?.indicador, 60), meta = str(m?.meta, 80);
      return indicador && meta ? { indicador, meta, referencia: strNull(m.referencia, 100), detalle: strNull(m.detalle, 240) } : null;
    }),
    metas_nota: strNull(o.metas_nota, 500),
    inversion: inversion && (inversion.total || inversion.detalle || inversion.reparto.length || inversion.ritmo) ? inversion : null,
    publicos: arr(o.publicos, 6, (p) => {
      p = obj(p);
      const nombre = str(p?.nombre, 100);
      return nombre ? { nombre, descripcion: str(p.descripcion, 500), intereses: textos(p.intereses, 10, 50) } : null;
    }),
    campanas: arr(o.campanas, 6, (c) => {
      c = obj(c);
      const nombre = str(c?.nombre, 120);
      return nombre ? {
        nombre, plataforma: strNull(c.plataforma, 40), objetivo: str(c.objetivo, 240),
        publico: strNull(c.publico, 400), mensaje: strNull(c.mensaje, 400),
        formatos: textos(c.formatos, 6, 60), presupuesto: strNull(c.presupuesto, 100), kpi: strNull(c.kpi, 160),
      } : null;
    }),
    creativos: arr(o.creativos, 8, (c) => {
      c = obj(c);
      const pieza = str(c?.pieza, 120);
      return pieza ? {
        pieza, formato: strNull(c.formato, 200), idea: str(c.idea, 600),
        especificaciones: textos(c.especificaciones, 10, 300),
        guion: arr(c.guion, 12, (g) => { g = obj(g); const e = str(g?.escena, 300); return e ? { tiempo: strNull(g.tiempo, 30), escena: e, texto: strNull(g.texto, 200) } : null; }),
        textos: arr(c.textos, 8, (t) => { t = obj(t); const x = str(t?.texto, 700); return x ? { uso: strNull(t.uso, 120), texto: x } : null; }),
        campanas: textos(c.campanas, 4, 120),
      } : null;
    }),
    calendario: arr(o.calendario, 6, (e) => {
      e = obj(e);
      const etapa = str(e?.etapa, 60), foco = str(e?.foco, 240);
      const acciones = textos(e?.acciones, 6, 300);
      return etapa && (foco || acciones.length) ? { etapa, fechas: strNull(e.fechas, 80), foco, acciones } : null;
    }),
    pruebas: arr(o.pruebas, 4, (p) => {
      p = obj(p);
      const que = str(p?.que, 240);
      return que ? { que, variantes: str(p.variantes, 400), decision: str(p.decision, 400) } : null;
    }),
    optimizacion: textos(o.optimizacion, 6, 400),
    necesitamos: textos(o.necesitamos, 6, 400),
    cierre: str(o.cierre, 800),
  };
  return { contenido, avisos: textos(o.avisos, 8, 400) };
}
