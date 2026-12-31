/* ============================================================================
   Estrategia mensual de pauta — renderer compartido (v2.2)
   ----------------------------------------------------------------------------
   Lo usan el panel del cliente (/paginas/perfil/, pestaña «Estrategia») y
   Gestión → Perfil de usuario (vista previa). Estilos en
   /assets/css/estrategia.css.

   MotorEstrategia.render(contenedor, fila, opciones)
     fila: una fila de public.estrategias (o de estrategias_publicadas()).
       · Con fila.contenido (generado con IA por la Edge Function
         generate-strategy): el documento completo, ver PROMPT.md de esa función.
       · Sin contenido (escritas a mano antes de la IA): los campos objetivo,
         presupuesto, metas, campanas, creativos y calendario con el formato de
         las recomendaciones (MotorRecs.cuerpo, /assets/js/recs-render.js).
     opciones.estado   true = marca el borrador (vista de Gestión)
     opciones.plegable true = botón «Contraer» para toda la estrategia y cada
                       sección se contrae con un clic en su título (panel del
                       cliente). Siempre empieza expandida.
   MotorEstrategia.mesTexto('2027-01-01') → 'Enero 2027'
   MotorEstrategia.tieneContenido(fila) → true si fue generada con IA

   Todo texto pasa por esc() antes de llegar al HTML. Los únicos valores que
   van a atributos de estilo son porcentajes numéricos validados y colores de
   una lista fija.
   ============================================================================ */
(function () {
    'use strict';

    var MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    var COLORES = ['#59a8c4', '#ffce7a', '#8fa8ff', '#7fd8a4', '#ff8fb1', '#c7ccd6'];

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
    }
    function inline(s) {
        return esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    }
    function isObj(x) { return x !== null && typeof x === 'object' && !Array.isArray(x); }
    function lista(v) { return Array.isArray(v) ? v : []; }
    function txt(v) { return typeof v === 'string' ? v.trim() : (typeof v === 'number' && isFinite(v) ? String(v) : ''); }
    // Párrafos (línea en blanco = párrafo nuevo; un salto simple se respeta).
    function parrafos(t, clase) {
        return String(t || '').replace(/\r/g, '').split(/\n\s*\n/).map(function (p) {
            p = p.trim();
            return p ? '<p' + (clase ? ' class="' + clase + '"' : '') + '>' + esc(p).replace(/\n/g, '<br>') + '</p>' : '';
        }).join('');
    }
    function pctNum(v) {
        var n = Number(v);
        return v !== null && v !== '' && isFinite(n) && n >= 0 && n <= 100 ? Math.round(n * 10) / 10 : null;
    }
    function pctTexto(n) { return String(n).replace('.', ',') + ' %'; }

    function mesTexto(mes) {
        var m = /^(\d{4})-(\d{2})/.exec(mes || '');
        if (!m) return '';
        var nombre = MESES[+m[2] - 1] || '';
        return nombre.charAt(0).toUpperCase() + nombre.slice(1) + ' ' + m[1];
    }
    function fechaLarga(iso) {
        var d = new Date(iso);
        return isNaN(d) ? '' : d.getDate() + ' de ' + MESES[d.getMonth()] + ' de ' + d.getFullYear();
    }
    function tieneContenido(fila) { return !!fila && isObj(fila.contenido); }

    function icoPlataforma(nombre) {
        var n = String(nombre || '').toLowerCase();
        if (/meta|facebook|instagram/.test(n)) return 'fab fa-meta';
        if (/google|youtube/.test(n)) return 'fab fa-google';
        if (/tiktok/.test(n)) return 'fab fa-tiktok';
        if (/linkedin/.test(n)) return 'fab fa-linkedin-in';
        if (/whatsapp/.test(n)) return 'fab fa-whatsapp';
        return 'fas fa-bullhorn';
    }

    /* ======================================================================
       Estrategia generada con IA
       ====================================================================== */

    // Sección numerada del documento.
    /* Plegado (opciones.plegable): pre es el prefijo de los id de esta
       estrategia; sin él, títulos y cuerpos sin botones. */
    function cabSec(pre, clase, interior) {
        if (!pre) return '<h3 class="est-sec-h">' + interior + '</h3>';
        return '<h3 class="est-sec-h"><button type="button" class="est-sec-t" aria-expanded="true" aria-controls="' + pre + '-' + clase + '">' +
            interior + '<i class="fas fa-chevron-down est-sec-chev" aria-hidden="true"></i></button></h3>';
    }
    function cuerpoSec(pre, clase, html) {
        return '<div class="est-txt"' + (pre ? ' id="' + pre + '-' + clase + '"' : '') + '>' + html + '</div>';
    }
    function botonPlegar(pre) {
        return pre ? '<button type="button" class="est-plegar" aria-expanded="true" aria-controls="' + pre + '-cuerpo"><span>Contraer</span><i class="fas fa-chevron-up" aria-hidden="true"></i></button>' : '';
    }
    function abrirCuerpo(pre) {
        return '<div class="est-cuerpo"' + (pre ? ' id="' + pre + '-cuerpo"' : '') + '>';
    }

    function seccion(n, clase, icono, color, titulo, cuerpo, pre) {
        if (!cuerpo) return '';
        return '<section class="est-sec est-sec--' + clase + '" style="--c:' + color + '">' +
            cabSec(pre, clase,
                '<span class="est-sec-ico" aria-hidden="true"><i class="fas ' + icono + '"></i></span>' +
                '<span class="est-num" aria-hidden="true">' + (n < 10 ? '0' : '') + n + '</span>' +
                esc(titulo)) +
            cuerpoSec(pre, clase, cuerpo) +
        '</section>';
    }
    function puntos(items, clase) {
        items = lista(items).map(txt).filter(Boolean);
        if (!items.length) return '';
        return '<ul class="' + clase + '">' + items.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul>';
    }
    function etiquetas(items) {
        items = lista(items).map(txt).filter(Boolean);
        if (!items.length) return '';
        return '<ul class="est-tags">' + items.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul>';
    }
    // Filas «Título: valor» de una tarjeta.
    function datos(pares) {
        var filas = pares.filter(function (p) { return p[1]; });
        if (!filas.length) return '';
        return '<dl class="est-dl">' + filas.map(function (p) {
            return '<div><dt>' + esc(p[0]) + '</dt><dd>' + p[1] + '</dd></div>';
        }).join('') + '</dl>';
    }

    /* Resumen ejecutivo: introducción y cuatro bloques (contenido v2). Las
       estrategias generadas antes lo traen como un solo texto: va en párrafos. */
    var RESUMEN = [
        { campo: 'contexto',   titulo: 'Dónde partimos',          icono: 'fa-location-dot',    color: '#8fa8ff' },
        { campo: 'estrategia', titulo: 'Cómo lo vamos a lograr',  icono: 'fa-route',           color: '#59a8c4' },
        { campo: 'inversion',  titulo: 'Cómo invertimos',         icono: 'fa-sack-dollar',     color: '#7fd8a4' },
        { campo: 'resultado',  titulo: 'Qué esperamos al cierre', icono: 'fa-flag-checkered', color: '#ffce7a' }
    ];
    function bResumen(r) {
        if (typeof r === 'string') return txt(r) ? '<div class="est-lead">' + parrafos(r) + '</div>' : '';
        if (!isObj(r)) return '';
        var bloques = RESUMEN.map(function (b) {
            var x = isObj(r[b.campo]) ? r[b.campo] : null;
            if (!x || !(txt(x.titulo) || txt(x.texto))) return '';
            return '<article class="est-res-item" style="--c:' + b.color + '">' +
                '<h4 class="est-res-l"><span class="est-res-ico" aria-hidden="true"><i class="fas ' + b.icono + '"></i></span>' + b.titulo + '</h4>' +
                (txt(x.titulo) ? '<p class="est-res-t">' + esc(txt(x.titulo)) + '</p>' : '') +
                (txt(x.texto) ? '<p class="est-res-x">' + esc(txt(x.texto)) + '</p>' : '') +
                puntos(x.puntos, 'est-bullets') +
            '</article>';
        }).join('');
        var intro = txt(r.intro);
        if (!intro && !bloques) return '';
        return '<section class="est-res" aria-label="Resumen ejecutivo">' +
            '<h3 class="est-res-h">Resumen ejecutivo</h3>' +
            (intro ? '<p class="est-res-intro">' + esc(intro) + '</p>' : '') +
            (bloques ? '<div class="est-res-grid">' + bloques + '</div>' : '') +
        '</section>';
    }

    function bPartida(c) {
        var p = c.punto_de_partida;
        if (!isObj(p)) return '';
        var d = lista(p.datos).filter(function (x) { return isObj(x) && txt(x.label) && txt(x.valor); });
        var html = parrafos(p.texto);
        if (d.length) {
            html += '<ul class="est-stats">' + d.map(function (x) {
                return '<li><strong>' + esc(txt(x.valor)) + '</strong><span>' + esc(txt(x.label)) + '</span></li>';
            }).join('') + '</ul>';
        }
        return html;
    }

    function bObjetivo(c) {
        var o = isObj(c.objetivo) ? c.objetivo : { principal: txt(c.objetivo) };
        var principal = txt(o.principal);
        if (!principal) return '';
        return '<p class="est-obj-p">' + esc(principal) + '</p>' + puntos(o.secundarios, 'est-checks');
    }

    function bInversion(c) {
        var inv = c.inversion;
        if (!isObj(inv)) return '';
        var reparto = lista(inv.reparto).filter(function (r) { return isObj(r) && txt(r.destino); });
        var conPct = reparto.filter(function (r) { return pctNum(r.porcentaje) !== null; });
        var suma = conPct.reduce(function (s, r) { return s + pctNum(r.porcentaje); }, 0);
        // La barra solo se dibuja si todos tienen porcentaje y no pasan del 100 %.
        var barra = reparto.length && conPct.length === reparto.length && suma > 0 && suma <= 100.5;
        var html = '';
        if (txt(inv.total)) html += '<div class="est-total"><span class="est-total-l">Presupuesto</span><strong>' + esc(txt(inv.total)) + '</strong></div>';
        if (txt(inv.detalle)) html += '<p class="est-total-d">' + esc(txt(inv.detalle)) + '</p>';
        if (barra) {
            html += '<div class="est-split" role="img" aria-label="Reparto: ' + esc(reparto.map(function (r) { return txt(r.destino) + ' ' + pctTexto(pctNum(r.porcentaje)); }).join(', ')) + '">' +
                reparto.map(function (r, i) {
                    return '<span style="width:' + pctNum(r.porcentaje) + '%;--c:' + COLORES[i % COLORES.length] + '"></span>';
                }).join('') +
            '</div>';
        }
        if (reparto.length) {
            html += '<ul class="est-legend">' + reparto.map(function (r, i) {
                var p = pctNum(r.porcentaje);
                return '<li style="--c:' + COLORES[i % COLORES.length] + '">' +
                    '<span class="est-legend-dot" aria-hidden="true"></span>' +
                    '<span class="est-legend-n">' + esc(txt(r.destino)) +
                        (txt(r.detalle) ? '<small>' + esc(txt(r.detalle)) + '</small>' : '') +
                    '</span>' +
                    '<span class="est-legend-v">' +
                        (p !== null ? '<strong>' + pctTexto(p) + '</strong>' : '') +
                        (txt(r.monto) ? '<small>' + esc(txt(r.monto)) + '</small>' : '') +
                    '</span>' +
                '</li>';
            }).join('') + '</ul>';
        }
        if (txt(inv.ritmo)) html += '<p class="est-note"><i class="fas fa-wave-square" aria-hidden="true"></i>' + esc(txt(inv.ritmo)) + '</p>';
        return html;
    }

    function bMetas(c) {
        var metas = lista(c.metas).filter(function (m) { return isObj(m) && txt(m.indicador) && txt(m.meta); });
        var html = '';
        if (metas.length) {
            html += '<ul class="est-kpis">' + metas.map(function (m, i) {
                return '<li' + (i === 0 ? ' class="est-kpi-main"' : '') + '>' +
                    '<span class="est-kpi-n">' + esc(txt(m.indicador)) + '</span>' +
                    '<strong class="est-kpi-v">' + esc(txt(m.meta)) + '</strong>' +
                    (txt(m.referencia) ? '<span class="est-kpi-r">' + esc(txt(m.referencia)) + '</span>' : '') +
                    (txt(m.detalle) ? '<span class="est-kpi-d">' + esc(txt(m.detalle)) + '</span>' : '') +
                '</li>';
            }).join('') + '</ul>';
        }
        if (txt(c.metas_nota)) html += '<p class="est-note"><i class="fas fa-circle-info" aria-hidden="true"></i>' + esc(txt(c.metas_nota)) + '</p>';
        return html;
    }

    function bPublicos(c) {
        var ps = lista(c.publicos).filter(function (p) { return isObj(p) && txt(p.nombre); });
        if (!ps.length) return '';
        return '<div class="est-cards">' + ps.map(function (p) {
            return '<article class="est-card">' +
                '<h4>' + esc(txt(p.nombre)) + '</h4>' +
                (txt(p.descripcion) ? '<p>' + esc(txt(p.descripcion)) + '</p>' : '') +
                etiquetas(p.intereses) +
            '</article>';
        }).join('') + '</div>';
    }

    function bCampanas(c) {
        var cs = lista(c.campanas).filter(function (x) { return isObj(x) && txt(x.nombre); });
        if (!cs.length) return '';
        return '<div class="est-cards est-cards--camp">' + cs.map(function (x) {
            var formatos = lista(x.formatos).map(txt).filter(Boolean);
            return '<article class="est-card">' +
                '<div class="est-card-top">' +
                    (txt(x.plataforma) ? '<span class="est-plat"><i class="' + icoPlataforma(x.plataforma) + '" aria-hidden="true"></i>' + esc(txt(x.plataforma)) + '</span>' : '<span></span>') +
                    (txt(x.presupuesto) ? '<span class="est-pill">' + esc(txt(x.presupuesto)) + '</span>' : '') +
                '</div>' +
                '<h4>' + esc(txt(x.nombre)) + '</h4>' +
                (txt(x.objetivo) ? '<p>' + esc(txt(x.objetivo)) + '</p>' : '') +
                datos([
                    ['Público', esc(txt(x.publico))],
                    ['Mensaje', esc(txt(x.mensaje))],
                    ['Formatos', esc(formatos.join(' · '))],
                    ['Se mide por', esc(txt(x.kpi))]
                ]) +
            '</article>';
        }).join('') + '</div>';
    }

    function bCreativos(c) {
        var cs = lista(c.creativos).filter(function (x) { return isObj(x) && txt(x.pieza); });
        if (!cs.length) return '';
        return '<div class="est-crea">' + cs.map(function (x, i) {
            var guion = lista(x.guion).filter(function (g) { return isObj(g) && txt(g.escena); });
            var textos = lista(x.textos).filter(function (t) { return isObj(t) && txt(t.texto); });
            var usos = lista(x.campanas).map(txt).filter(Boolean);
            var conTexto = guion.some(function (g) { return txt(g.texto); });
            return '<article class="est-card est-crea-item">' +
                '<div class="est-crea-h">' +
                    '<span class="est-crea-n" aria-hidden="true">' + (i + 1) + '</span>' +
                    '<div><h4>' + esc(txt(x.pieza)) + '</h4>' +
                    (txt(x.formato) ? '<span class="est-crea-f">' + esc(txt(x.formato)) + '</span>' : '') + '</div>' +
                '</div>' +
                (txt(x.idea) ? '<p>' + esc(txt(x.idea)) + '</p>' : '') +
                puntos(x.especificaciones, 'est-bullets') +
                (guion.length
                    ? '<div class="est-guion-w"><table class="est-guion">' +
                        '<thead><tr><th scope="col">Tiempo</th><th scope="col">Qué se ve</th>' + (conTexto ? '<th scope="col">Texto en pantalla</th>' : '') + '</tr></thead>' +
                        '<tbody>' + guion.map(function (g) {
                            return '<tr><td>' + esc(txt(g.tiempo)) + '</td><td data-l="Qué se ve">' + esc(txt(g.escena)) + '</td>' + (conTexto ? '<td data-l="Texto en pantalla">' + esc(txt(g.texto)) + '</td>' : '') + '</tr>';
                        }).join('') + '</tbody></table></div>'
                    : '') +
                (textos.length
                    ? '<div class="est-copys">' + textos.map(function (t) {
                        return '<figure class="est-copy">' +
                            (txt(t.uso) ? '<figcaption>' + esc(txt(t.uso)) + '</figcaption>' : '') +
                            '<blockquote>' + esc(txt(t.texto)).replace(/\n/g, '<br>') + '</blockquote>' +
                        '</figure>';
                    }).join('') + '</div>'
                    : '') +
                (usos.length ? '<p class="est-crea-u"><i class="fas fa-bullhorn" aria-hidden="true"></i>Se usa en: ' + esc(usos.join(' · ')) + '</p>' : '') +
            '</article>';
        }).join('') + '</div>';
    }

    function bCalendario(c) {
        var es = lista(c.calendario).filter(function (e) { return isObj(e) && txt(e.etapa); });
        if (!es.length) return '';
        return '<ol class="est-time est-time--ia">' + es.map(function (e) {
            var acciones = lista(e.acciones).map(txt).filter(Boolean);
            return '<li>' +
                '<span class="est-time-dot" aria-hidden="true"></span>' +
                '<div class="est-time-h"><strong>' + esc(txt(e.etapa)) + '</strong>' +
                    (txt(e.fechas) ? '<span class="est-time-f">' + esc(txt(e.fechas)) + '</span>' : '') + '</div>' +
                (txt(e.foco) ? '<p class="est-time-foco">' + esc(txt(e.foco)) + '</p>' : '') +
                (acciones.length ? '<ul>' + acciones.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join('') + '</ul>' : '') +
            '</li>';
        }).join('') + '</ol>';
    }

    function bPruebas(c) {
        var ps = lista(c.pruebas).filter(function (p) { return isObj(p) && txt(p.que); });
        if (!ps.length) return '';
        return '<div class="est-cards">' + ps.map(function (p) {
            return '<article class="est-card est-test">' +
                '<h4>' + esc(txt(p.que)) + '</h4>' +
                datos([
                    ['Comparamos', esc(txt(p.variantes))],
                    ['Cómo decidimos', esc(txt(p.decision))]
                ]) +
            '</article>';
        }).join('') + '</div>';
    }

    function renderIA(fila, c, opts, pre) {
        var plataformas = lista(c.plataformas).map(txt).filter(Boolean);
        var n = 0;
        function sec(clase, icono, color, titulo, cuerpo) {
            if (!cuerpo) return '';
            n++;
            return seccion(n, clase, icono, color, titulo, cuerpo, pre);
        }
        var partida = sec('partida', 'fa-chart-line', '#8fa8ff', 'Punto de partida', bPartida(c));
        var objetivo = sec('objetivo', 'fa-bullseye', '#59a8c4', 'Objetivo del mes', bObjetivo(c));
        var inversion = sec('inversion', 'fa-sack-dollar', '#7fd8a4', 'Inversión', bInversion(c));
        var metas = sec('metas', 'fa-flag-checkered', '#ffce7a', 'Metas del mes', bMetas(c));
        var publicos = sec('publicos', 'fa-users', '#ff8fb1', 'Públicos', bPublicos(c));
        var campanas = sec('campanas', 'fa-bullhorn', '#8fa8ff', 'Campañas', bCampanas(c));
        var creativos = sec('creativos', 'fa-photo-film', '#ff8fb1', 'Creativos', bCreativos(c));
        var calendario = sec('calendario', 'fa-calendar-week', '#59a8c4', 'Calendario', bCalendario(c));
        var pruebas = sec('pruebas', 'fa-flask', '#ffce7a', 'Pruebas del mes', bPruebas(c));
        var optim = sec('optimizacion', 'fa-sliders', '#7fd8a4', 'Cómo vamos a optimizar', puntos(c.optimizacion, 'est-checks'));
        var necesitamos = sec('necesitamos', 'fa-handshake', '#ffce7a', 'Lo que necesitamos', puntos(c.necesitamos, 'est-checks est-checks--todo'));

        var actualizada = fechaLarga(fila.updated_at || fila.created_at);
        return '<article class="est est--ia" aria-label="Estrategia de ' + esc(mesTexto(fila.mes)) + '">' +
            '<header class="est-head">' +
                '<div class="est-head-top">' +
                    '<span class="est-eyebrow">Estrategia de pauta</span>' +
                    '<span class="est-head-r">' +
                        (actualizada ? '<span class="est-meta">Actualizada el ' + esc(actualizada) + '</span>' : '') +
                        botonPlegar(pre) +
                    '</span>' +
                '</div>' +
                '<h2 class="est-title">' + esc(mesTexto(fila.mes)) +
                    (opts.estado && fila.status !== 'publicado' ? ' <span class="est-flag">Borrador</span>' : '') +
                '</h2>' +
                (txt(c.enfoque) ? '<p class="est-enfoque">' + esc(txt(c.enfoque)) + '</p>' : '') +
                (plataformas.length ? '<ul class="est-chips">' + plataformas.map(function (p) {
                    return '<li><i class="' + icoPlataforma(p) + '" aria-hidden="true"></i>' + esc(p) + '</li>';
                }).join('') + '</ul>' : '') +
            '</header>' +
            abrirCuerpo(pre) +
            bResumen(c.resumen) +
            '<div class="est-grid">' +
                partida +
                (objetivo && inversion ? '<div class="est-duo">' + objetivo + inversion + '</div>' : objetivo + inversion) +
                metas + publicos + campanas + creativos + calendario + pruebas +
                (optim && necesitamos ? '<div class="est-duo">' + optim + necesitamos + '</div>' : optim + necesitamos) +
            '</div>' +
            (txt(c.cierre) ? '<footer class="est-cierre"><i class="fas fa-quote-left" aria-hidden="true"></i>' + parrafos(c.cierre) + '</footer>' : '') +
            '</div>' +
        '</article>';
    }

    /* ======================================================================
       Estrategias escritas a mano antes de la IA (sin contenido)
       ====================================================================== */

    var SECCIONES = [
        { campo: 'objetivo',    titulo: 'Objetivo del mes',    icono: 'fa-bullseye',       color: '#59a8c4' },
        { campo: 'presupuesto', titulo: 'Inversión',           icono: 'fa-sack-dollar',    color: '#7fd8a4' },
        { campo: 'metas',       titulo: 'Metas del mes',       icono: 'fa-flag-checkered', color: '#ffce7a' },
        { campo: 'campanas',    titulo: 'Campañas y públicos', icono: 'fa-bullhorn',       color: '#8fa8ff' },
        { campo: 'creativos',   titulo: 'Creativos',           icono: 'fa-photo-film',     color: '#ff8fb1' },
        { campo: 'calendario',  titulo: 'Calendario',          icono: 'fa-calendar-week',  color: '#59a8c4' }
    ];

    // Texto con el formato de las recomendaciones (párrafos, viñetas, pasos…).
    function texto(t) {
        if (!String(t || '').trim()) return '';
        if (window.MotorRecs && typeof MotorRecs.cuerpo === 'function') return MotorRecs.cuerpo(t);
        return String(t).replace(/\r/g, '').split(/\n\s*\n/).map(function (p) {
            return p.trim() ? '<p>' + inline(p.trim().replace(/\s*\n\s*/g, ' ')) + '</p>' : '';
        }).join('');
    }
    function lineas(t) {
        return String(t || '').replace(/\r/g, '').split('\n');
    }
    // «- Nombre: valor» o «1. Nombre: valor» → { nombre, valor }
    function par(linea) {
        var m = /^(?:[-•]\s+|\d{1,2}[.)]\s+)?([^:]{1,60}?)\s*:\s*(.+)$/.exec(linea.trim());
        return m ? { nombre: m[1].trim(), valor: m[2].trim() } : null;
    }

    function presupuesto(t) {
        var total = '', reparto = [], resto = [];
        lineas(t).forEach(function (l) {
            var p = par(l), m;
            if (p && !total && /^(total|inversi[oó]n|presupuesto)\b/i.test(p.nombre)) { total = p.valor; return; }
            if (p && (m = /^(\d{1,3}(?:[.,]\d+)?)\s*%(.*)$/.exec(p.valor))) {
                reparto.push({ nombre: p.nombre, pct: parseFloat(m[1].replace(',', '.')), extra: m[2].replace(/^\s*[·,(—–-]\s*/, '').replace(/\)\s*$/, '').trim() });
                return;
            }
            resto.push(l);
        });
        var suma = reparto.reduce(function (s, r) { return s + r.pct; }, 0);
        // Un reparto que pasa del 100 % no se dibuja: se deja como lista.
        if (suma > 100.5 || !reparto.length) {
            resto = lineas(t).filter(function (l) { var p = par(l); return !(p && total && p.valor === total); });
            reparto = [];
        }
        var html = '';
        if (total) html += '<div class="est-total"><span class="est-total-l">Inversión del mes</span><strong>' + inline(total) + '</strong></div>';
        if (reparto.length) {
            html += '<div class="est-split" role="img" aria-label="Reparto: ' + esc(reparto.map(function (r) { return r.nombre + ' ' + r.pct + ' %'; }).join(', ')) + '">' +
                reparto.map(function (r, i) {
                    return '<span style="width:' + r.pct + '%;--c:' + COLORES[i % COLORES.length] + '"></span>';
                }).join('') +
            '</div>' +
            '<ul class="est-legend">' + reparto.map(function (r, i) {
                return '<li style="--c:' + COLORES[i % COLORES.length] + '">' +
                    '<span class="est-legend-dot" aria-hidden="true"></span>' +
                    '<span class="est-legend-n">' + inline(r.nombre) + (r.extra ? ' <small>' + inline(r.extra) + '</small>' : '') + '</span>' +
                    '<strong>' + String(r.pct).replace('.', ',') + ' %</strong>' +
                '</li>';
            }).join('') + '</ul>';
        }
        html += texto(resto.join('\n'));
        return html;
    }

    function metasManual(t) {
        var kpis = [], resto = [];
        lineas(t).forEach(function (l) {
            var p = par(l);
            if (p) kpis.push(p); else resto.push(l);
        });
        var html = '';
        if (kpis.length) {
            html += '<ul class="est-kpis">' + kpis.map(function (k) {
                return '<li><span class="est-kpi-n">' + inline(k.nombre) + '</span><strong class="est-kpi-v">' + inline(k.valor) + '</strong></li>';
            }).join('') + '</ul>';
        }
        return html + texto(resto.join('\n'));
    }

    function calendarioManual(t) {
        var etapas = lineas(t).map(function (l) { return l.trim(); }).filter(Boolean).map(function (l) {
            var p = par(l);
            return p ? p : { nombre: '', valor: l.replace(/^(?:[-•]\s+|\d{1,2}[.)]\s+)/, '') };
        });
        if (!etapas.length) return '';
        return '<ol class="est-time">' + etapas.map(function (e) {
            return '<li>' +
                '<span class="est-time-dot" aria-hidden="true"></span>' +
                (e.nombre ? '<strong>' + inline(e.nombre) + '</strong>' : '') +
                '<span>' + inline(e.valor) + '</span>' +
            '</li>';
        }).join('') + '</ol>';
    }

    function renderManual(fila, opts, pre) {
        var bloques = SECCIONES.map(function (s) {
            var valor = fila[s.campo];
            if (!String(valor || '').trim()) return '';
            var cuerpo;
            if (s.campo === 'objetivo') cuerpo = '<div class="est-obj">' + texto(valor) + '</div>';
            else if (s.campo === 'presupuesto') cuerpo = presupuesto(valor);
            else if (s.campo === 'metas') cuerpo = metasManual(valor);
            else if (s.campo === 'calendario') cuerpo = calendarioManual(valor);
            else cuerpo = texto(valor);
            return '<section class="est-sec est-sec--' + s.campo + '" style="--c:' + s.color + '">' +
                cabSec(pre, s.campo, '<span class="est-sec-ico" aria-hidden="true"><i class="fas ' + s.icono + '"></i></span>' + esc(s.titulo)) +
                cuerpoSec(pre, s.campo, cuerpo) +
            '</section>';
        }).join('');

        var actualizada = fechaLarga(fila.updated_at || fila.created_at);
        var meta = actualizada ? '<span class="est-meta">Actualizada el ' + esc(actualizada) + '</span>' : '';
        return '<article class="est est--manual" aria-label="Estrategia de ' + esc(mesTexto(fila.mes)) + '">' +
            '<header class="est-head">' +
                (pre && bloques
                    ? '<div class="est-head-top"><span class="est-eyebrow">Estrategia de pauta</span><span class="est-head-r">' + meta + botonPlegar(pre) + '</span></div>'
                    : '<span class="est-eyebrow">Estrategia de pauta</span>') +
                '<h2 class="est-title">' + esc(mesTexto(fila.mes)) +
                    (opts.estado && fila.status !== 'publicado' ? ' <span class="est-flag">Borrador</span>' : '') +
                '</h2>' +
                (pre && bloques ? '' : meta) +
            '</header>' +
            (bloques
                ? abrirCuerpo(pre) + '<div class="est-grid est-grid--manual">' + bloques + '</div></div>'
                : '<p class="est-vacia">Esta estrategia todavía no tiene contenido.</p>') +
        '</article>';
    }

    /* ---------- Render ---------- */

    // Botones de plegado: «Contraer» (toda la estrategia menos el encabezado)
    // y el título de cada sección. aria-controls apunta al bloque que ocultan.
    function activarPlegado(art) {
        if (!art) return;
        art.addEventListener('click', function (ev) {
            var b = ev.target && ev.target.closest ? ev.target.closest('.est-plegar, .est-sec-t') : null;
            if (!b || !art.contains(b)) return;
            var abrir = b.getAttribute('aria-expanded') !== 'true';
            b.setAttribute('aria-expanded', abrir ? 'true' : 'false');
            var bloque = document.getElementById(b.getAttribute('aria-controls'));
            if (bloque) bloque.hidden = !abrir;
            if (b.classList.contains('est-plegar')) {
                art.classList.toggle('est--plegada', !abrir);
                b.querySelector('span').textContent = abrir ? 'Contraer' : 'Ver estrategia';
            } else {
                b.closest('.est-sec').classList.toggle('est-sec--cerrada', !abrir);
            }
        });
    }

    var contador = 0;
    function render(container, fila, opts) {
        opts = opts || {};
        if (!container) return;
        if (!fila) { container.innerHTML = ''; return; }
        var pre = opts.plegable ? 'est' + (++contador) : '';
        container.innerHTML = tieneContenido(fila) ? renderIA(fila, fila.contenido, opts, pre) : renderManual(fila, opts, pre);
        if (pre) activarPlegado(container.querySelector('.est'));
    }

    window.MotorEstrategia = { render: render, mesTexto: mesTexto, tieneContenido: tieneContenido, SECCIONES: SECCIONES, version: '2.2' };
})();
