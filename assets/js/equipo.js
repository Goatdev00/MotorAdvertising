/**
 * equipo.js — Panel del empleado y su ficha en Gestión.
 *
 *   MotorEquipo.panel(el, perfil, {db, previa})   panel del empleado (/paginas/perfil/)
 *   MotorEquipo.ficha(el, perfil, {db})           Gestión → perfil de un empleado
 *   MotorEquipo.archivos(el, perfil, {db})        Gestión → perfil de un cliente:
 *                                                 lo que el equipo subió para él
 *
 * El empleado solo usa las funciones equipo_* de la base; las tablas son del
 * superadmin (ver supabase/setup-equipo.sql). Estilos: assets/css/equipo.css.
 */
(function () {
    'use strict';

    var TIPOS = {
        documento: ['Documento', 'fa-file-lines'],
        foto: ['Fotos', 'fa-image'],
        video: ['Video', 'fa-film'],
        carpeta: ['Carpeta', 'fa-folder-open'],
        enlace: ['Otro link', 'fa-link']
    };
    var ESTADO_ENTREGA = { por_revisar: 'Por revisar', cambios: 'Pide cambios', aprobado: 'Aprobado' };
    var ESTADO_TAREA = { pendiente: 'Pendiente', en_curso: 'En curso', hecha: 'Hecha' };
    var MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
    var DRIVE = /^https:\/\/(drive|docs)\.google\.com\//i;

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
    }
    function hoy() { return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }); }
    // Acepta '2026-12-31' o una fecha con hora (se muestra en hora de Colombia).
    function fecha(v) {
        if (!v) return '';
        var d = v.length > 10 ? new Date(v).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }) : v;
        var p = d.split('-');
        return (+p[2]) + ' ' + MESES[+p[1] - 1] + ' ' + p[0];
    }
    function opciones(mapa, sel) {
        return Object.keys(mapa).map(function (k) {
            var t = Array.isArray(mapa[k]) ? mapa[k][0] : mapa[k];
            return '<option value="' + esc(k) + '"' + (k === (sel || '') ? ' selected' : '') + '>' + esc(t) + '</option>';
        }).join('');
    }
    function opcionesClientes(clientes, sel, vacio) {
        return '<option value="">' + esc(vacio) + '</option>' + clientes.map(function (c) {
            return '<option value="' + esc(c.id) + '"' + (c.id === sel ? ' selected' : '') + '>' + esc(c.nombre) + '</option>';
        }).join('');
    }
    // Completa https:// si falta y descarta lo que no sea una dirección web.
    function limpiarUrl(t) {
        t = (t || '').trim();
        if (!t) return '';
        if (/^http:\/\//i.test(t)) t = 'https://' + t.slice(7);
        else if (!/^[a-z][a-z0-9+.-]*:/i.test(t)) t = 'https://' + t;
        try {
            var u = new URL(t);
            return u.protocol === 'https:' && u.hostname.indexOf('.') > 0 ? u.href : '';
        } catch (e) { return ''; }
    }
    function enlace(x) {
        var u = limpiarUrl(x.url);
        return u ? '<a href="' + esc(u) + '" target="_blank" rel="noopener noreferrer">' + esc(x.titulo) + '</a>' : '<strong>' + esc(x.titulo) + '</strong>';
    }
    function icono(tipo) {
        var t = TIPOS[tipo] || TIPOS.enlace;
        return '<span class="eq-tipo" title="' + t[0] + '"><i class="fas ' + t[1] + '" aria-hidden="true"></i></span>';
    }
    function chip(mapa, e) { return '<span class="eq-chip ' + esc(e) + '">' + esc(mapa[e] || e) + '</span>'; }
    function vacio(t) { return '<div class="eq-vacio">' + t + '</div>'; }
    function msg(el, t, tipo) { el.textContent = t || ''; el.className = 'eq-msg' + (tipo ? ' ' + tipo : ''); }
    function titulo(ico, t, id) {
        return '<h2><i class="fas ' + ico + '" aria-hidden="true"></i> ' + t + ' <span class="eq-n" id="' + id + '" hidden></span></h2>';
    }
    function cuenta(el, n, aviso) {
        el.hidden = !n;
        el.textContent = aviso ? n + ' ' + aviso : n;
        el.classList.toggle('aviso', !!aviso);
    }
    // P0001 = mensaje escrito por nosotros en la base; el resto se generaliza.
    function error(e) {
        if (e && e.code === 'P0001') return e.message;
        if (e && (e.code === 'PGRST202' || e.code === 'PGRST205' || e.code === '42P01')) return 'Esta sección aún no está activada en la base de datos.';
        if (e && e.code === '42501') return 'Tu cuenta no tiene permiso para hacer esto.';
        return 'No se pudo completar. Revisa tu conexión e intenta de nuevo.';
    }
    // Resuelve los datos o rechaza con el error de Supabase.
    function pedir(q) {
        return Promise.resolve(q).then(function (r) { if (r.error) throw r.error; return r.data; });
    }
    function porId(lista, id) { return lista.filter(function (x) { return x.id === id; })[0]; }
    function vencida(t) { return t.estado !== 'hecha' && t.fecha_limite && t.fecha_limite < hoy(); }

    /* ── Formulario de un link: lo usan el empleado (entrega) y Gestión ───── */
    // o: {titulo, boton, clientes, vacio, general, soloDrive, dato, guardar(valores) → Promise, cerrar()}
    function formulario(caja, o) {
        var d = o.dato || {};
        caja.hidden = false;
        caja.innerHTML =
            '<form class="eq-form" novalidate>' +
                '<h3>' + esc(o.titulo) + '</h3>' +
                '<div class="eq-grid">' +
                    '<div class="eq-f"><label for="eqf-cliente">Cliente</label><select id="eqf-cliente">' + opcionesClientes(o.clientes, d.cliente_id, o.vacio) + '</select></div>' +
                    '<div class="eq-f"><label for="eqf-tipo">Qué es</label><select id="eqf-tipo">' + opciones(TIPOS, d.tipo || 'documento') + '</select></div>' +
                    '<div class="eq-f ancho"><label for="eqf-titulo">Nombre</label><input type="text" id="eqf-titulo" maxlength="140" value="' + esc(d.titulo) + '" placeholder="Ej. Fotos de producto, enero"></div>' +
                    '<div class="eq-f ancho"><label for="eqf-url">Link</label><input type="url" id="eqf-url" maxlength="2000" inputmode="url" spellcheck="false" value="' + esc(d.url) + '" placeholder="https://drive.google.com/…">' +
                        (o.soloDrive ? '<small>Sube el archivo a Google Drive, pulsa «Compartir», dale acceso a Motor Advertising y pega aquí el link. Para una página que no sea de Drive, elige «Otro link».</small>' : '') + '</div>' +
                    '<div class="eq-f ancho"><label for="eqf-nota">Nota (opcional)</label><textarea id="eqf-nota" maxlength="1000">' + esc(d.nota) + '</textarea></div>' +
                '</div>' +
                '<div class="eq-acc"><button type="submit" class="eq-btn pri">' + esc(o.boton) + '</button>' +
                    '<button type="button" class="eq-btn" data-a="cerrar">Cancelar</button>' +
                    '<p class="eq-msg" role="status" aria-live="polite"></p></div>' +
            '</form>';
        var f = caja.querySelector('form'), m = f.querySelector('.eq-msg'), btn = f.querySelector('[type=submit]');
        function campo(n) { return f.querySelector('#eqf-' + n); }
        function mal(n, t) { msg(m, t, 'err'); campo(n).focus(); }
        function cerrar() { caja.hidden = true; caja.innerHTML = ''; }
        f.querySelector('[data-a=cerrar]').addEventListener('click', cerrar);
        f.addEventListener('submit', function (e) {
            e.preventDefault();
            if (btn.disabled) return;
            var v = {
                cliente_id: campo('cliente').value || null, tipo: campo('tipo').value,
                titulo: campo('titulo').value.trim(), url: limpiarUrl(campo('url').value), nota: campo('nota').value.trim()
            };
            if (!v.cliente_id && !o.general) return mal('cliente', 'Elige para qué cliente es.');
            if (!v.titulo) return mal('titulo', 'Escribe un nombre para reconocerlo.');
            if (!v.url) return mal('url', 'Pega un link válido.');
            if (o.soloDrive && v.tipo !== 'enlace' && !DRIVE.test(v.url)) return mal('url', 'El archivo debe estar en Google Drive. Si es otra página, elige «Otro link».');
            btn.disabled = true;
            msg(m, 'Guardando…');
            o.guardar(v).then(cerrar, function (err) { btn.disabled = false; msg(m, error(err), 'err'); });
        });
        campo(d.id ? 'titulo' : 'cliente').focus();
        caja.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }

    /* ── Panel del empleado ───────────────────────────────────────────────── */
    function panel(el, p, o) {
        var db = o.db, D = { clientes: [], enlaces: [], entregas: [], tareas: [] };
        el.classList.add('eq');
        el.innerHTML = '<div class="eq-vacio"><i class="fas fa-circle-notch fa-spin"></i> Cargando tu trabajo…</div>';

        function traer() {
            return pedir(db.rpc('equipo_panel', { p_empleado: p.id })).then(function (d) { D = d; });
        }
        // En la vista previa «Ver como» se ve igual, pero nada se guarda.
        function bloqueado(m) {
            if (o.previa) msg(m, 'Vista previa: aquí no se guarda ningún cambio.', 'err');
            return o.previa;
        }

        function armar() {
            el.innerHTML =
                '<section class="eq-card" id="eq-tareas"><div class="eq-h">' + titulo('fa-list-check', 'Mis tareas', 'eq-tareas-n') + '</div>' +
                    '<div class="eq-lista"></div><p class="eq-msg" role="status" aria-live="polite" style="margin-top:12px"></p></section>' +
                '<section class="eq-card" id="eq-entregas"><div class="eq-h">' + titulo('fa-cloud-arrow-up', 'Mis entregas', 'eq-entregas-n') +
                    (D.clientes.length ? '<button type="button" class="eq-btn pri" data-a="nueva"><i class="fas fa-plus" aria-hidden="true"></i> Subir entrega</button>' : '') + '</div>' +
                    '<p class="eq-ayuda">Documentos, fotos, videos o links de tu trabajo. Los archivos van en <strong>Google Drive</strong> y aquí pegas el link.</p>' +
                    '<div class="eq-caja" hidden></div><div class="eq-filtros"></div><div class="eq-lista"></div>' +
                    '<p class="eq-msg" role="status" aria-live="polite" style="margin-top:12px"></p></section>' +
                '<section class="eq-card" id="eq-links"><div class="eq-h">' + titulo('fa-link', 'Links para ti', 'eq-links-n') + '</div>' +
                    '<p class="eq-ayuda">Carpetas, documentos y páginas que Motor Advertising compartió contigo.</p>' +
                    '<div class="eq-filtros"></div><div class="eq-lista"></div></section>';
            filtros('eq-entregas', D.entregas, entregas);
            filtros('eq-links', D.enlaces, links);
            tareas(); entregas(); links(); eventos();
        }
        function q(id, s) { return el.querySelector('#' + id + ' ' + s); }

        // Buscador y filtro por cliente, solo cuando hay algo que filtrar.
        function filtros(id, lista, pintar) {
            var caja = q(id, '.eq-filtros'), vistos = {}, clientes = [];
            var antes = { t: (caja.querySelector('input') || {}).value || '', c: (caja.querySelector('select') || {}).value || '' };
            lista.forEach(function (x) {
                var k = x.cliente_id || 'general';
                if (!vistos[k]) { vistos[k] = 1; clientes.push({ id: k, nombre: x.cliente || (x.cliente_id ? 'Cliente sin nombre' : 'General') }); }
            });
            caja.hidden = lista.length < 2;
            caja.innerHTML = lista.length < 2 ? '' :
                '<input type="search" placeholder="Buscar…" aria-label="Buscar" value="' + esc(antes.t) + '">' +
                '<select aria-label="Filtrar por cliente">' + opcionesClientes(clientes, antes.c, 'Todos los clientes') + '</select>';
            caja.oninput = caja.onchange = pintar;
        }
        function filtrar(id, lista) {
            var t = q(id, '.eq-filtros input'), c = q(id, '.eq-filtros select');
            var txt = t ? t.value.trim().toLowerCase() : '', cli = c ? c.value : '';
            return lista.filter(function (x) {
                return (!cli || (x.cliente_id || 'general') === cli) &&
                    (!txt || (x.titulo + ' ' + x.nota + ' ' + (x.cliente || '')).toLowerCase().indexOf(txt) >= 0);
            });
        }

        function tareas() {
            var abiertas = D.tareas.filter(function (t) { return t.estado !== 'hecha'; }).length;
            cuenta(el.querySelector('#eq-tareas-n'), abiertas);
            q('eq-tareas', '.eq-lista').innerHTML = D.tareas.map(function (t) {
                return '<div class="eq-item ' + esc(t.estado) + '" data-id="' + esc(t.id) + '">' +
                    '<div class="eq-txt"><strong>' + esc(t.titulo) + '</strong>' +
                        '<span class="eq-sub">' + esc(t.cliente || 'General') + (t.fecha_limite ? ' · Para el ' + fecha(t.fecha_limite) : '') + '</span>' +
                        (t.detalle ? '<p class="eq-nota">' + esc(t.detalle) + '</p>' : '') + '</div>' +
                    '<div class="eq-der">' + (vencida(t) ? '<span class="eq-chip vencida">Vencida</span>' : '') +
                        '<select class="eq-sel" aria-label="Estado de ' + esc(t.titulo) + '">' + opciones(ESTADO_TAREA, t.estado) + '</select></div></div>';
            }).join('') || vacio('No tienes tareas asignadas.');
        }
        function entregas() {
            cuenta(el.querySelector('#eq-entregas-n'), D.entregas.length);
            var l = filtrar('eq-entregas', D.entregas);
            q('eq-entregas', '.eq-lista').innerHTML = l.map(function (x) {
                return '<div class="eq-item" data-id="' + esc(x.id) + '">' + icono(x.tipo) +
                    '<div class="eq-txt">' + enlace(x) + '<span class="eq-sub">' + esc(x.cliente || 'Sin cliente') + ' · ' + fecha(x.created_at) + '</span>' +
                        (x.nota ? '<p class="eq-nota">' + esc(x.nota) + '</p>' : '') +
                        (x.comentario ? '<p class="eq-nota motor"><i class="fas fa-comment" aria-hidden="true"></i> Motor: ' + esc(x.comentario) + '</p>' : '') + '</div>' +
                    '<div class="eq-der">' + chip(ESTADO_ENTREGA, x.estado) +
                        (x.estado === 'aprobado' ? '' :
                            '<button type="button" class="eq-ico" data-a="editar" title="Corregir" aria-label="Corregir ' + esc(x.titulo) + '"><i class="fas fa-pen" aria-hidden="true"></i></button>' +
                            '<button type="button" class="eq-ico del" data-a="borrar" title="Eliminar" aria-label="Eliminar ' + esc(x.titulo) + '"><i class="fas fa-trash-can" aria-hidden="true"></i></button>') +
                    '</div></div>';
            }).join('') || vacio(D.entregas.length ? 'Sin resultados.' : D.clientes.length ? 'Aún no has subido nada.' : 'Todavía no tienes clientes asignados. Cuando Motor Advertising te asigne uno, podrás subir tus entregas aquí.');
        }
        function links() {
            cuenta(el.querySelector('#eq-links-n'), D.enlaces.length);
            var l = filtrar('eq-links', D.enlaces);
            q('eq-links', '.eq-lista').innerHTML = l.map(function (x) {
                return '<div class="eq-item">' + icono(x.tipo) + '<div class="eq-txt">' + enlace(x) +
                    '<span class="eq-sub">' + esc(x.cliente || 'General') + ' · ' + esc((TIPOS[x.tipo] || TIPOS.enlace)[0]) + '</span>' +
                    (x.nota ? '<p class="eq-nota">' + esc(x.nota) + '</p>' : '') + '</div></div>';
            }).join('') || vacio(D.enlaces.length ? 'Sin resultados.' : 'Aún no te han compartido links.');
        }

        function abrir(x) {
            formulario(q('eq-entregas', '.eq-caja'), {
                titulo: x ? 'Corregir entrega' : 'Nueva entrega', boton: x ? 'Guardar cambios' : 'Subir entrega',
                clientes: D.clientes, vacio: 'Elige el cliente…', soloDrive: true,
                // Con un solo cliente ya viene elegido.
                dato: x || (D.clientes.length === 1 ? { cliente_id: D.clientes[0].id } : null),
                guardar: function (v) {
                    if (o.previa) return Promise.reject({ code: 'P0001', message: 'Vista previa: aquí no se guarda ningún cambio.' });
                    return pedir(db.rpc('equipo_guardar_entrega', {
                        p_id: x ? x.id : null, p_cliente: v.cliente_id, p_tipo: v.tipo, p_titulo: v.titulo, p_url: v.url, p_nota: v.nota
                    })).then(function () { refrescar(x ? 'Cambios guardados. Queda por revisar.' : 'Entrega subida. Queda por revisar.'); });
                }
            });
        }
        // Vuelve a leer todo tras escribir. Lo escrito ya quedó guardado aunque la lectura falle.
        function refrescar(texto) {
            var m = q('eq-entregas', '> .eq-msg');
            msg(m, texto, 'ok');
            return traer().then(function () {
                filtros('eq-entregas', D.entregas, entregas);
                entregas();
            }, function () { msg(m, texto + ' No pudimos actualizar la lista: recarga la página.', 'err'); });
        }

        function eventos() {
            var mt = q('eq-tareas', '.eq-msg'), me = q('eq-entregas', '> .eq-msg');
            q('eq-tareas', '.eq-lista').addEventListener('change', function (e) {
                var t = porId(D.tareas, e.target.closest('.eq-item').getAttribute('data-id'));
                if (bloqueado(mt)) { e.target.value = t.estado; return; }
                e.target.disabled = true;
                var nuevo = e.target.value;
                pedir(db.rpc('equipo_estado_tarea', { p_id: t.id, p_estado: nuevo })).then(function () {
                    t.estado = nuevo; msg(mt, 'Tarea actualizada.', 'ok');
                }, function (err) { msg(mt, error(err), 'err'); }).then(tareas);
            });
            q('eq-entregas', '').addEventListener('click', function (e) {
                var b = e.target.closest('[data-a]');
                if (!b) return;
                var a = b.getAttribute('data-a');
                if (a === 'nueva') { msg(me, ''); abrir(null); return; }
                if (a !== 'editar' && a !== 'borrar') return;
                var x = porId(D.entregas, b.closest('.eq-item').getAttribute('data-id'));
                if (a === 'editar') { msg(me, ''); abrir(x); return; }
                if (bloqueado(me)) return;
                if (!window.confirm('¿Eliminar «' + x.titulo + '»? El archivo sigue en tu Drive.')) return;
                b.disabled = true;
                pedir(db.rpc('equipo_borrar_entrega', { p_id: x.id })).then(function () {
                    var caja = q('eq-entregas', '.eq-caja');
                    caja.hidden = true; caja.innerHTML = '';
                    return refrescar('Entrega eliminada.');
                }, function (err) { b.disabled = false; msg(me, error(err), 'err'); });
            });
        }

        return traer().then(armar, function (err) {
            el.innerHTML = vacio(esc(error(err)) + '<br><br><button type="button" class="eq-btn">Reintentar</button>');
            el.querySelector('button').addEventListener('click', function () { panel(el, p, o); });
        });
    }

    /* ── Gestión: revisar entregas (ficha del empleado y ficha del cliente) ── */
    // filtro: {empleado_id} o {cliente_id}. nombres: id → nombre de la otra parte.
    function revisar(card, db, columna, id, nombres, otra) {
        var filas = [], lista = card.querySelector('.eq-lista'), m = card.querySelector('.eq-msg'), n = card.querySelector('.eq-n');
        function pintar() {
            var por = filas.filter(function (x) { return x.estado === 'por_revisar'; }).length;
            if (por) cuenta(n, por, 'por revisar'); else cuenta(n, filas.length);
            lista.innerHTML = filas.map(function (x) {
                return '<div class="eq-item" data-id="' + esc(x.id) + '">' + icono(x.tipo) +
                    '<div class="eq-txt">' + enlace(x) + '<span class="eq-sub">' + esc(nombres[x[otra]] || (otra === 'cliente_id' ? 'Sin cliente' : 'Ya no está en el equipo')) + ' · ' + fecha(x.created_at) + '</span>' +
                        (x.nota ? '<p class="eq-nota">' + esc(x.nota) + '</p>' : '') + '</div>' +
                    '<div class="eq-der">' + chip(ESTADO_ENTREGA, x.estado) +
                        (x.estado === 'aprobado' ? '' : '<button type="button" class="eq-btn" data-e="aprobado"><i class="fas fa-check" aria-hidden="true"></i> Aprobar</button>') +
                        '<button type="button" class="eq-btn" data-e="cambios">' + (x.estado === 'cambios' ? 'Guardar comentario' : 'Pedir cambios') + '</button>' +
                        '<button type="button" class="eq-ico del" data-e="borrar" title="Eliminar" aria-label="Eliminar ' + esc(x.titulo) + '"><i class="fas fa-trash-can" aria-hidden="true"></i></button></div>' +
                    '<input type="text" class="eq-com" maxlength="1000" value="' + esc(x.comentario) + '" placeholder="Comentario para el empleado (opcional al aprobar)" aria-label="Comentario sobre ' + esc(x.titulo) + '"></div>';
            }).join('') || vacio('Aún no hay entregas.');
        }
        lista.addEventListener('click', function (e) {
            var b = e.target.closest('[data-e]');
            if (!b) return;
            var item = b.closest('.eq-item'), x = porId(filas, item.getAttribute('data-id')), a = b.getAttribute('data-e');
            var com = item.querySelector('.eq-com');
            if (a === 'borrar' && !window.confirm('¿Eliminar «' + x.titulo + '»? El archivo sigue en Drive.')) return;
            if (a === 'cambios' && !com.value.trim()) { msg(m, 'Escribe en el comentario qué hay que cambiar.', 'err'); com.focus(); return; }
            b.disabled = true;
            var t = db.from('equipo_enlaces');
            pedir(a === 'borrar' ? t.delete().eq('id', x.id)
                : t.update({ estado: a, comentario: com.value.trim() }).eq('id', x.id)).then(function () {
                // Lo escrito en los comentarios de otras filas no se pierde al repintar.
                var borrador = {};
                lista.querySelectorAll('.eq-item').forEach(function (i) { borrador[i.getAttribute('data-id')] = i.querySelector('.eq-com').value; });
                if (a === 'borrar') filas = filas.filter(function (y) { return y !== x; });
                else { x.estado = a; x.comentario = com.value.trim(); }
                pintar();
                lista.querySelectorAll('.eq-item').forEach(function (i) { i.querySelector('.eq-com').value = borrador[i.getAttribute('data-id')]; });
                msg(m, a === 'borrar' ? 'Entrega eliminada.' : a === 'aprobado' ? 'Entrega aprobada.' : 'El empleado ya ve tu comentario en su panel.', 'ok');
            }).catch(function (err) { b.disabled = false; msg(m, error(err), 'err'); });
        });
        return pedir(db.from('equipo_enlaces').select('*').eq('es_entrega', true).eq(columna, id).order('created_at', { ascending: false }))
            .then(function (d) { filas = d; pintar(); }, function (err) { lista.innerHTML = vacio(esc(error(err))); });
    }
    function mapaNombres(perfiles) {
        var r = {};
        perfiles.forEach(function (x) { r[x.id] = x.full_name || x.email; });
        return r;
    }

    /* ── Gestión: ficha de un empleado ────────────────────────────────────── */
    function ficha(el, p, o) {
        var db = o.db, clientes = [], asignados = {}, enlaces = [], accesos = {}, tareas = [], nombres = {};
        el.classList.add('eq');
        el.innerHTML = '<div class="eq-vacio"><i class="fas fa-circle-notch fa-spin"></i> Cargando…</div>';

        Promise.all([
            pedir(db.from('profiles').select('id, full_name, email, role').order('full_name')),
            pedir(db.from('equipo_asignaciones').select('cliente_id').eq('empleado_id', p.id)),
            pedir(db.from('equipo_enlaces').select('*').eq('es_entrega', false).order('created_at', { ascending: false })),
            pedir(db.from('equipo_accesos').select('enlace_id').eq('empleado_id', p.id)),
            pedir(db.from('equipo_tareas').select('*').eq('empleado_id', p.id).order('created_at', { ascending: false }))
        ]).then(function (r) {
            nombres = mapaNombres(r[0]);
            r[1].forEach(function (x) { asignados[x.cliente_id] = true; });
            clientes = r[0].filter(function (x) { return x.role === 'empresa' || asignados[x.id]; })
                .map(function (x) { return { id: x.id, nombre: nombres[x.id] }; });
            enlaces = r[2];
            r[3].forEach(function (x) { accesos[x.enlace_id] = true; });
            tareas = r[4];
            armar();
        }, function (err) { el.innerHTML = vacio(esc(error(err))); });

        function armar() {
            var pie = '<p class="eq-msg" role="status" aria-live="polite" style="margin-top:12px"></p></section>';
            el.innerHTML =
                '<section class="eq-card" id="eg-clientes"><div class="eq-h">' + titulo('fa-building', 'Sus clientes', 'eg-clientes-n') + '</div>' +
                    '<p class="eq-ayuda">Al subir una entrega solo podrá elegir los clientes marcados. De cada uno ve <strong>solo el nombre</strong>. Se guarda al marcar.</p>' +
                    '<div class="eq-checks">' + (clientes.map(function (c) {
                        return '<label class="eq-check"><input type="checkbox" value="' + esc(c.id) + '"' + (asignados[c.id] ? ' checked' : '') + '> <span>' + esc(c.nombre) + '</span></label>';
                    }).join('') || 'Aún no hay cuentas de Empresa.') + '</div>' + pie +
                '<section class="eq-card" id="eg-links"><div class="eq-h">' + titulo('fa-link', 'Links que puede ver', 'eg-links-n') +
                    '<button type="button" class="eq-btn pri" data-a="nuevo"><i class="fas fa-plus" aria-hidden="true"></i> Agregar link</button></div>' +
                    '<p class="eq-ayuda">Solo ve los que tengan marcado <strong>«Lo ve»</strong>. La lista es la misma para todo el equipo: en cada empleado eliges cuáles le muestras. Quien reciba el link también necesita permiso en Drive.</p>' +
                    '<div class="eq-caja" hidden></div><div class="eq-lista"></div>' + pie +
                '<section class="eq-card" id="eg-tareas"><div class="eq-h">' + titulo('fa-list-check', 'Tareas', 'eg-tareas-n') +
                    '<button type="button" class="eq-btn pri" data-a="nueva"><i class="fas fa-plus" aria-hidden="true"></i> Nueva tarea</button></div>' +
                    '<div class="eq-caja" hidden></div><div class="eq-lista"></div>' + pie +
                '<section class="eq-card" id="entregas"><div class="eq-h">' + titulo('fa-cloud-arrow-up', 'Entregas', 'eg-entregas-n') + '</div>' +
                    '<p class="eq-ayuda">Lo que ha subido. Una vez aprobada, ya no la puede cambiar ni borrar.</p><div class="eq-lista"></div>' + pie;
            pintarClientes(); pintarLinks(); pintarTareas();
            eventosClientes(); eventosLinks(); eventosTareas();
            revisar(el.querySelector('#entregas'), db, 'empleado_id', p.id, nombres, 'cliente_id').then(function () {
                if (window.location.hash === '#entregas') el.querySelector('#entregas').scrollIntoView();
            });
        }
        function q(id, s) { return el.querySelector('#' + id + ' ' + s); }

        function pintarClientes() { cuenta(el.querySelector('#eg-clientes-n'), Object.keys(asignados).length); }
        function eventosClientes() {
            var m = q('eg-clientes', '.eq-msg');
            q('eg-clientes', '.eq-checks').addEventListener('change', function (e) {
                var c = e.target, id = c.value, si = c.checked;
                c.disabled = true;
                pedir(si ? db.from('equipo_asignaciones').insert({ empleado_id: p.id, cliente_id: id })
                    : db.from('equipo_asignaciones').delete().eq('empleado_id', p.id).eq('cliente_id', id)).then(function () {
                    if (si) asignados[id] = true; else delete asignados[id];
                    pintarClientes();
                    msg(m, nombres[id] + (si ? ' asignado.' : ' quitado. Sus entregas anteriores se conservan.'), 'ok');
                }).catch(function (err) { c.checked = !si; msg(m, error(err), 'err'); })
                    .then(function () { c.disabled = false; });
            });
        }

        function pintarLinks() {
            cuenta(el.querySelector('#eg-links-n'), enlaces.filter(function (x) { return accesos[x.id]; }).length);
            q('eg-links', '.eq-lista').innerHTML = enlaces.map(function (x) {
                return '<div class="eq-item' + (accesos[x.id] ? '' : ' no') + '" data-id="' + esc(x.id) + '">' + icono(x.tipo) +
                    '<div class="eq-txt">' + enlace(x) + '<span class="eq-sub">' + esc(nombres[x.cliente_id] || 'General') + ' · ' + fecha(x.created_at) + '</span>' +
                        (x.nota ? '<p class="eq-nota">' + esc(x.nota) + '</p>' : '') + '</div>' +
                    '<div class="eq-der"><label class="eq-ve"><input type="checkbox"' + (accesos[x.id] ? ' checked' : '') + ' aria-label="Lo ve: ' + esc(x.titulo) + '"> Lo ve</label>' +
                        '<button type="button" class="eq-ico" data-a="editar" title="Editar" aria-label="Editar ' + esc(x.titulo) + '"><i class="fas fa-pen" aria-hidden="true"></i></button>' +
                        '<button type="button" class="eq-ico del" data-a="borrar" title="Eliminar" aria-label="Eliminar ' + esc(x.titulo) + '"><i class="fas fa-trash-can" aria-hidden="true"></i></button></div></div>';
            }).join('') || vacio('Aún no hay links guardados.');
        }
        function eventosLinks() {
            var m = q('eg-links', '> .eq-msg'), caja = q('eg-links', '.eq-caja');
            function abrir(x) {
                formulario(caja, {
                    titulo: x ? 'Editar link' : 'Agregar link', boton: x ? 'Guardar cambios' : 'Agregar y mostrárselo',
                    clientes: clientes, vacio: 'General (sin cliente)', general: true, dato: x,
                    guardar: function (v) {
                        if (x) return pedir(db.from('equipo_enlaces').update(v).eq('id', x.id)).then(function () {
                            Object.assign(x, v); pintarLinks(); msg(m, 'Link actualizado para todos los que lo ven.', 'ok');
                        });
                        return pedir(db.from('equipo_enlaces').insert(v).select().single()).then(function (nuevo) {
                            enlaces.unshift(nuevo);
                            // El link ya existe: si falla el acceso, queda en la lista sin marcar.
                            return pedir(db.from('equipo_accesos').insert({ enlace_id: nuevo.id, empleado_id: p.id })).then(function () {
                                accesos[nuevo.id] = true; msg(m, 'Link agregado. Ya lo ve en su panel.', 'ok');
                            }, function () { msg(m, 'El link se guardó, pero falta mostrárselo: marca «Lo ve».', 'err'); }).then(pintarLinks);
                        });
                    }
                });
            }
            q('eg-links', '').addEventListener('click', function (e) {
                var b = e.target.closest('[data-a]');
                if (!b) return;
                var a = b.getAttribute('data-a');
                if (a === 'nuevo') { msg(m, ''); abrir(null); return; }
                if (a !== 'editar' && a !== 'borrar') return;
                var x = porId(enlaces, b.closest('.eq-item').getAttribute('data-id'));
                if (a === 'editar') { msg(m, ''); abrir(x); return; }
                if (!window.confirm('¿Eliminar «' + x.titulo + '» para todo el equipo? Para ocultárselo solo a esta persona, desmarca «Lo ve».')) return;
                b.disabled = true;
                pedir(db.from('equipo_enlaces').delete().eq('id', x.id)).then(function () {
                    enlaces = enlaces.filter(function (y) { return y !== x; }); delete accesos[x.id];
                    caja.hidden = true; caja.innerHTML = '';
                    pintarLinks(); msg(m, 'Link eliminado.', 'ok');
                }).catch(function (err) { b.disabled = false; msg(m, error(err), 'err'); });
            });
            q('eg-links', '> .eq-lista').addEventListener('change', function (e) {
                var c = e.target, id = c.closest('.eq-item').getAttribute('data-id'), si = c.checked;
                c.disabled = true;
                pedir(si ? db.from('equipo_accesos').insert({ enlace_id: id, empleado_id: p.id })
                    : db.from('equipo_accesos').delete().eq('enlace_id', id).eq('empleado_id', p.id)).then(function () {
                    if (si) accesos[id] = true; else delete accesos[id];
                    msg(m, si ? 'Ya lo ve en su panel.' : 'Ya no lo ve en su panel. Si tenía permiso en Drive, quítalo allá también.', 'ok');
                }, function (err) { msg(m, error(err), 'err'); }).then(pintarLinks);
            });
        }

        function pintarTareas() {
            cuenta(el.querySelector('#eg-tareas-n'), tareas.filter(function (t) { return t.estado !== 'hecha'; }).length);
            q('eg-tareas', '.eq-lista').innerHTML = tareas.map(function (t) {
                return '<div class="eq-item ' + esc(t.estado) + '" data-id="' + esc(t.id) + '"><div class="eq-txt"><strong>' + esc(t.titulo) + '</strong>' +
                    '<span class="eq-sub">' + esc(nombres[t.cliente_id] || 'General') + (t.fecha_limite ? ' · Para el ' + fecha(t.fecha_limite) : '') + '</span>' +
                    (t.detalle ? '<p class="eq-nota">' + esc(t.detalle) + '</p>' : '') + '</div>' +
                    '<div class="eq-der">' + (vencida(t) ? '<span class="eq-chip vencida">Vencida</span>' : '') + chip(ESTADO_TAREA, t.estado) +
                    '<button type="button" class="eq-ico" data-a="editar" title="Editar" aria-label="Editar ' + esc(t.titulo) + '"><i class="fas fa-pen" aria-hidden="true"></i></button>' +
                    '<button type="button" class="eq-ico del" data-a="borrar" title="Eliminar" aria-label="Eliminar ' + esc(t.titulo) + '"><i class="fas fa-trash-can" aria-hidden="true"></i></button></div></div>';
            }).join('') || vacio('Aún no le has puesto tareas.');
        }
        function eventosTareas() {
            var m = q('eg-tareas', '> .eq-msg'), caja = q('eg-tareas', '.eq-caja');
            function cerrar() { caja.hidden = true; caja.innerHTML = ''; }
            function abrir(t) {
                var d = t || {};
                caja.hidden = false;
                caja.innerHTML = '<form class="eq-form" novalidate><h3>' + (t ? 'Editar tarea' : 'Nueva tarea') + '</h3><div class="eq-grid">' +
                    '<div class="eq-f ancho"><label for="eqt-titulo">Tarea</label><input type="text" id="eqt-titulo" maxlength="140" value="' + esc(d.titulo) + '"></div>' +
                    '<div class="eq-f"><label for="eqt-cliente">Cliente</label><select id="eqt-cliente">' + opcionesClientes(clientes, d.cliente_id, 'General (sin cliente)') + '</select></div>' +
                    '<div class="eq-f"><label for="eqt-fecha">Fecha límite (opcional)</label><input type="date" id="eqt-fecha" value="' + esc(d.fecha_limite) + '"></div>' +
                    '<div class="eq-f ancho"><label for="eqt-detalle">Detalle (opcional)</label><textarea id="eqt-detalle" maxlength="2000">' + esc(d.detalle) + '</textarea></div></div>' +
                    '<div class="eq-acc"><button type="submit" class="eq-btn pri">' + (t ? 'Guardar cambios' : 'Asignar tarea') + '</button>' +
                    '<button type="button" class="eq-btn" data-c="1">Cancelar</button><p class="eq-msg" role="status" aria-live="polite"></p></div></form>';
                var f = caja.querySelector('form'), fm = f.querySelector('.eq-msg'), btn = f.querySelector('[type=submit]');
                f.querySelector('[data-c]').addEventListener('click', cerrar);
                f.addEventListener('submit', function (e) {
                    e.preventDefault();
                    if (btn.disabled) return;
                    var v = {
                        titulo: f.querySelector('#eqt-titulo').value.trim(), cliente_id: f.querySelector('#eqt-cliente').value || null,
                        fecha_limite: f.querySelector('#eqt-fecha').value || null, detalle: f.querySelector('#eqt-detalle').value.trim()
                    };
                    if (!v.titulo) { msg(fm, 'Escribe la tarea.', 'err'); f.querySelector('#eqt-titulo').focus(); return; }
                    btn.disabled = true;
                    var q1 = t ? db.from('equipo_tareas').update(v).eq('id', t.id)
                        : db.from('equipo_tareas').insert(Object.assign({ empleado_id: p.id }, v));
                    pedir(q1.select().single()).then(function (r) {
                        if (t) Object.assign(t, r); else tareas.unshift(r);
                        cerrar(); pintarTareas(); msg(m, t ? 'Tarea actualizada.' : 'Tarea asignada. Ya la ve en su panel.', 'ok');
                    }).catch(function (err) { btn.disabled = false; msg(fm, error(err), 'err'); });
                });
                f.querySelector('#eqt-titulo').focus();
            }
            q('eg-tareas', '').addEventListener('click', function (e) {
                var b = e.target.closest('[data-a]');
                if (!b) return;
                var a = b.getAttribute('data-a');
                if (a === 'nueva') { msg(m, ''); abrir(null); return; }
                var t = porId(tareas, b.closest('.eq-item').getAttribute('data-id'));
                if (a === 'editar') { msg(m, ''); abrir(t); return; }
                if (!window.confirm('¿Eliminar la tarea «' + t.titulo + '»?')) return;
                b.disabled = true;
                pedir(db.from('equipo_tareas').delete().eq('id', t.id)).then(function () {
                    tareas = tareas.filter(function (y) { return y !== t; });
                    cerrar(); pintarTareas(); msg(m, 'Tarea eliminada.', 'ok');
                }).catch(function (err) { b.disabled = false; msg(m, error(err), 'err'); });
            });
        }
    }

    /* ── Gestión: lo que el equipo subió para un cliente ──────────────────── */
    function archivos(el, p, o) {
        el.classList.add('eq');
        el.innerHTML = '<section class="eq-card"><div class="eq-h">' + titulo('fa-folder-open', 'Entregas del equipo', 'ec-n') + '</div>' +
            '<p class="eq-ayuda">Lo que tus empleados han subido para este cliente. El cliente no lo ve.</p>' +
            '<div class="eq-lista"></div><p class="eq-msg" role="status" aria-live="polite" style="margin-top:12px"></p></section>';
        pedir(o.db.from('profiles').select('id, full_name, email').eq('role', 'empleado')).then(function (r) {
            return revisar(el.querySelector('.eq-card'), o.db, 'cliente_id', p.id, mapaNombres(r), 'empleado_id');
        }).catch(function (err) { el.querySelector('.eq-lista').innerHTML = vacio(esc(error(err))); });
    }

    window.MotorEquipo = { panel: panel, ficha: ficha, archivos: archivos };
})();
