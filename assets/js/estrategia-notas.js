/* ============================================================================
   Notas del cliente en su estrategia (v1.0)
   ----------------------------------------------------------------------------
   Panel del cliente (/paginas/perfil/, pestaña «Estrategia»): debajo de cada
   sección de la estrategia ya pintada (MotorEstrategia.render) agrega sus notas
   con el estado («Enviada» / «Vista por Motor») y el botón «Dejar una nota».
   Las notas se envían a la Edge Function nota-estrategia, que las guarda y
   avisa al equipo. Estilos en /assets/css/estrategia-notas.css.

   MotorEstrategiaNotas.decorar(contenedor, fila, opciones)
     fila      la estrategia que se está viendo (de estrategias_publicadas()).
     opciones.notas   todas las notas del cliente (se agregan aquí las nuevas).
     opciones.previa  true = vista previa del superadmin: se ve igual, no envía.
     opciones.enviar  function (estrategiaId, seccion, texto) → Promise que
                      resuelve { nota } o { error: 'mensaje' }.
   MotorEstrategiaNotas.NOMBRES  clave de sección → nombre («Campañas»…).
   MotorEstrategiaNotas.fecha(iso) → '31 de diciembre de 2026'

   Todo lo que escribió el cliente entra al DOM con textContent.
   ============================================================================ */
(function () {
    'use strict';

    var NOMBRES = {
        resumen: 'Resumen ejecutivo', partida: 'Punto de partida', objetivo: 'Objetivo del mes',
        inversion: 'Inversión', presupuesto: 'Inversión', metas: 'Metas del mes', publicos: 'Públicos',
        campanas: 'Campañas', creativos: 'Creativos', calendario: 'Calendario', pruebas: 'Pruebas del mes',
        optimizacion: 'Cómo vamos a optimizar', necesitamos: 'Lo que necesitamos'
    };
    var MAX = 2000;
    var MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    var contador = 0;

    function fecha(iso) {
        var d = new Date(iso);
        return isNaN(d) ? '' : d.getDate() + ' de ' + MESES[d.getMonth()] + ' de ' + d.getFullYear();
    }
    function el(tag, clase, texto) {
        var e = document.createElement(tag);
        if (clase) e.className = clase;
        if (texto != null) e.textContent = texto;
        return e;
    }
    function icono(clases) {
        var i = el('i', clases);
        i.setAttribute('aria-hidden', 'true');
        return i;
    }
    // Clave de una sección pintada: est-sec--campanas → 'campanas'; el resumen → 'resumen'.
    function claveDe(sec) {
        if (sec.classList.contains('est-res')) return 'resumen';
        var m = /(?:^|\s)est-sec--([a-z]+)(?:\s|$)/.exec(sec.className);
        return m && NOMBRES[m[1]] ? m[1] : '';
    }

    function decorar(contenedor, fila, opts) {
        opts = opts || {};
        if (!contenedor || !fila || !fila.id) return;
        var notas = opts.notas || [];
        contenedor.querySelectorAll('section.est-sec, section.est-res').forEach(function (sec) {
            var clave = claveDe(sec);
            if (!clave || sec.querySelector(':scope > .estn')) return;
            sec.appendChild(bloque(fila, clave, notas, opts));
        });
    }

    function bloque(fila, clave, notas, opts) {
        var id = 'estn' + (++contador);
        var caja = el('div', 'estn');
        caja.setAttribute('data-seccion', clave);

        var lista = el('ul', 'estn-lista');
        lista.setAttribute('aria-label', 'Tus notas sobre ' + NOMBRES[clave]);
        caja.appendChild(lista);

        var abrir = el('button', 'estn-abrir');
        abrir.type = 'button';
        abrir.setAttribute('aria-expanded', 'false');
        abrir.setAttribute('aria-controls', id + '-form');
        abrir.appendChild(icono('fas fa-comment-dots'));
        var abrirTxt = el('span', '', 'Dejar una nota');
        abrir.appendChild(abrirTxt);
        caja.appendChild(abrir);

        var form = el('form', 'estn-form');
        form.id = id + '-form';
        form.hidden = true;
        form.noValidate = true;
        var label = el('label', 'estn-l', 'Tu nota sobre «' + NOMBRES[clave] + '»');
        label.setAttribute('for', id + '-txt');
        var area = el('textarea', 'estn-txt');
        area.id = id + '-txt';
        area.maxLength = MAX;
        area.rows = 3;
        area.placeholder = 'Escribe tu comentario, duda o idea. El equipo de Motor la recibe al instante.';
        var acc = el('div', 'estn-acc');
        var enviar = el('button', 'estn-enviar');
        enviar.type = 'submit';
        enviar.appendChild(icono('fas fa-paper-plane'));
        enviar.appendChild(el('span', '', 'Enviar nota'));
        var cancelar = el('button', 'estn-cancelar', 'Cancelar');
        cancelar.type = 'button';
        var cuenta = el('span', 'estn-cuenta', '0/' + MAX);
        cuenta.setAttribute('aria-hidden', 'true');
        acc.appendChild(enviar);
        acc.appendChild(cancelar);
        acc.appendChild(cuenta);
        form.appendChild(label);
        form.appendChild(area);
        form.appendChild(acc);
        caja.appendChild(form);

        var msg = el('p', 'estn-msg');
        msg.setAttribute('role', 'status');
        msg.setAttribute('aria-live', 'polite');
        caja.appendChild(msg);

        function mias() {
            return notas.filter(function (n) { return n.estrategia_id === fila.id && n.seccion === clave; })
                .sort(function (a, b) { return String(a.created_at).localeCompare(String(b.created_at)); });
        }
        function pintar() {
            var ns = mias();
            lista.textContent = '';
            lista.hidden = !ns.length;
            ns.forEach(function (n) {
                var li = el('li', 'estn-item' + (n.visto_at ? ' estn-item--vista' : ''));
                var p = el('p', 'estn-texto', n.texto);
                var meta = el('p', 'estn-meta');
                var est = el('span', 'estn-est');
                est.appendChild(icono(n.visto_at ? 'fas fa-check-double' : 'fas fa-check'));
                est.appendChild(document.createTextNode(n.visto_at ? 'Vista por Motor' : 'Enviada'));
                meta.appendChild(est);
                var cuando = fecha(n.created_at);
                if (cuando) meta.appendChild(el('span', 'estn-fecha', cuando));
                li.appendChild(p);
                li.appendChild(meta);
                lista.appendChild(li);
            });
            abrirTxt.textContent = ns.length ? 'Agregar otra nota' : 'Dejar una nota';
        }
        function mostrar(si) {
            form.hidden = !si;
            abrir.hidden = si;
            abrir.setAttribute('aria-expanded', si ? 'true' : 'false');
            if (si) area.focus();
        }
        function aviso(t, tipo) {
            msg.textContent = t || '';
            msg.className = 'estn-msg' + (tipo ? ' estn-msg--' + tipo : '');
        }

        abrir.addEventListener('click', function () { aviso(''); mostrar(true); });
        cancelar.addEventListener('click', function () { mostrar(false); aviso(''); abrir.focus(); });
        area.addEventListener('input', function () { cuenta.textContent = area.value.length + '/' + MAX; });
        form.addEventListener('submit', function (ev) {
            ev.preventDefault();
            if (enviar.disabled) return;
            var texto = area.value.trim();
            if (!texto) { aviso('Escribe tu nota.', 'err'); area.focus(); return; }
            if (opts.previa) {
                aviso('Vista previa: aquí el cliente envía su nota. En este modo no se envía nada.', 'previa');
                return;
            }
            if (typeof opts.enviar !== 'function') return;
            enviar.disabled = true;
            aviso('Enviando…');
            Promise.resolve(opts.enviar(fila.id, clave, texto)).then(function (r) {
                if (r && r.nota) {
                    notas.push(r.nota);
                    area.value = '';
                    cuenta.textContent = '0/' + MAX;
                    pintar();
                    mostrar(false);
                    aviso('Listo: tu nota le llegó al equipo de Motor.', 'ok');
                    abrir.focus();
                } else {
                    aviso((r && r.error) || 'No pudimos enviar tu nota. Intenta de nuevo.', 'err');
                }
            }, function () {
                aviso('No pudimos enviar tu nota. Revisa tu conexión e intenta de nuevo.', 'err');
            }).then(function () { enviar.disabled = false; });
        });

        pintar();
        return caja;
    }

    window.MotorEstrategiaNotas = { decorar: decorar, NOMBRES: NOMBRES, fecha: fecha, version: '1.0' };
})();
