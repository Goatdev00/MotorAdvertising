/* ============================================================================
   Estrategia mensual de pauta — renderer compartido (v1.0)
   ----------------------------------------------------------------------------
   Lo usan el panel del cliente (/paginas/perfil/, pestaña «Estrategia») y
   Gestión → Perfil de usuario (vista previa del editor). Estilos en
   /assets/css/estrategia.css. Los textos con formato usan MotorRecs.cuerpo
   (/assets/js/recs-render.js, que debe cargarse antes): mismo formato que las
   recomendaciones.

   MotorEstrategia.render(contenedor, fila, opciones)
     fila: una fila de public.estrategias (ver supabase/setup-estrategias.sql)
     opciones.estado   true = marca el borrador (vista de Gestión)
   MotorEstrategia.mesTexto('2027-01-01') → 'Enero 2027'
   MotorEstrategia.SECCIONES: campos de la plantilla, en orden, con su título

   Además del formato de las recomendaciones:
     presupuesto  «Total: $2.500.000» → cifra destacada
                  «- Meta Ads: 70 %»  → barra de reparto (si suman 100 % o menos)
     metas        «Costo por mensaje: menos de $3.000» → tarjeta de indicador
     calendario   «Semana 1: lanzamiento» → una etapa de la línea de tiempo
   ============================================================================ */
(function () {
    'use strict';

    var MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    var COLORES = ['#59a8c4', '#ffce7a', '#8fa8ff', '#7fd8a4', '#ff8fb1', '#c7ccd6'];

    var SECCIONES = [
        { campo: 'objetivo',    titulo: 'Objetivo del mes',    icono: 'fa-bullseye',       color: '#59a8c4' },
        { campo: 'presupuesto', titulo: 'Inversión',           icono: 'fa-sack-dollar',    color: '#7fd8a4' },
        { campo: 'metas',       titulo: 'Metas del mes',       icono: 'fa-flag-checkered', color: '#ffce7a' },
        { campo: 'campanas',    titulo: 'Campañas y públicos', icono: 'fa-bullhorn',       color: '#8fa8ff' },
        { campo: 'creativos',   titulo: 'Creativos',           icono: 'fa-photo-film',     color: '#ff8fb1' },
        { campo: 'calendario',  titulo: 'Calendario',          icono: 'fa-calendar-week',  color: '#59a8c4' }
    ];

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
    }
    function inline(s) {
        return esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    }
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

    /* ---------- Bloques especiales ---------- */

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

    function metas(t) {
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

    function calendario(t) {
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

    /* ---------- Render ---------- */

    function render(container, fila, opts) {
        opts = opts || {};
        if (!container) return;
        if (!fila) { container.innerHTML = ''; return; }

        var bloques = SECCIONES.map(function (s) {
            var valor = fila[s.campo];
            if (!String(valor || '').trim()) return '';
            var cuerpo;
            if (s.campo === 'objetivo') cuerpo = '<div class="est-obj">' + texto(valor) + '</div>';
            else if (s.campo === 'presupuesto') cuerpo = presupuesto(valor);
            else if (s.campo === 'metas') cuerpo = metas(valor);
            else if (s.campo === 'calendario') cuerpo = calendario(valor);
            else cuerpo = texto(valor);
            return '<section class="est-sec est-sec--' + s.campo + '" style="--c:' + s.color + '">' +
                '<h3 class="est-sec-h"><span class="est-sec-ico" aria-hidden="true"><i class="fas ' + s.icono + '"></i></span>' + esc(s.titulo) + '</h3>' +
                '<div class="est-txt">' + cuerpo + '</div>' +
            '</section>';
        }).join('');

        var actualizada = fechaLarga(fila.updated_at || fila.created_at);
        container.innerHTML =
            '<article class="est" aria-label="Estrategia de ' + esc(mesTexto(fila.mes)) + '">' +
                '<header class="est-head">' +
                    '<span class="est-eyebrow">Estrategia de pauta</span>' +
                    '<h2 class="est-title">' + esc(mesTexto(fila.mes)) +
                        (opts.estado && fila.status !== 'publicado' ? ' <span class="est-flag">Borrador</span>' : '') +
                    '</h2>' +
                    (actualizada ? '<span class="est-meta">Actualizada el ' + esc(actualizada) + '</span>' : '') +
                '</header>' +
                (bloques
                    ? '<div class="est-grid">' + bloques + '</div>'
                    : '<p class="est-vacia">Esta estrategia todavía no tiene contenido.</p>') +
            '</article>';
    }

    window.MotorEstrategia = { render: render, mesTexto: mesTexto, SECCIONES: SECCIONES, version: '1.0' };
})();
