/**
 * Quiz de criterio para entrevistas (trabajo.ingecosa.com.ar/quiz/?c=CODIGO).
 *
 * Acá está solo la mecánica. Las preguntas y los puntajes están en privado/QuizContenido.gs, que se sube al
 * Apps Script con clasp pero NO al repo (es público). Sin ese archivo, QUIZ no existe y el quiz no arranca.
 *
 * - Cada postulación recibe un código único (pestaña QUIZ de la planilla, con botón para mandarlo por WhatsApp).
 * - El tiempo lo controla el servidor: cada pregunta tiene su plazo desde que se muestra; si vence, cuenta como
 *   sin responder (en las de desarrollo se guarda lo último que se llegó a escribir) y sigue la próxima.
 * - Una pregunta por vez, sin volver atrás; orden de preguntas y de opciones mezclado para cada candidato.
 * - El candidato nunca recibe puntajes. El estado de cada uno vive en Script Properties (quiz_<código>).
 */

var QUIZ_HOJA = 'QUIZ';
var QUIZ_LINK = 'https://trabajo.ingecosa.com.ar/quiz/?c=';
var QUIZ_COLS = ['NOMBRE', 'CELULAR', 'MANDAR', 'ENVIADO', 'ESTADO', 'VERSIÓN', 'EMPEZÓ', 'TERMINÓ', 'MINUTOS',
  'SALIDAS DE LA PÁGINA', 'PEGADO / SALTOS', 'AUTOMÁTICO (de 27)', 'D1', 'NOTA D1', 'D2', 'NOTA D2', 'D3', 'NOTA D3',
  'TOTAL (de 36)', 'DETALLE', 'LINK', 'CÓDIGO', 'EMAIL'];
var QUIZ_ANCHOS = [190, 140, 150, 80, 150, 70, 120, 120, 75, 150, 150, 95, 320, 70, 320, 70, 320, 70, 90, 420, 120, 100, 200];
var QC = {}; QUIZ_COLS.forEach(function (c, i) { QC[c] = i + 1; });
var QUIZ_GRACIA_MS = { mc: 8000, dev: 20000 }; // margen por la demora de la red al enviar justo al final
var QUIZ_NOMBRE_PRUEBA = 'PRUEBA Quiz (borrar)';
var QUIZ_ERR_LINK = 'Este link no es válido. Revisá que lo hayas copiado completo del mensaje que te mandamos.';

function quizAccion_(d) {
  if (typeof QUIZ === 'undefined') return { ok: false, error: 'El cuestionario no está disponible en este momento.' };
  if (d.accion === 'quizSincronizar') return { ok: true, nuevos: quizSincronizar_() };
  if (d.accion === 'quizPrueba') return quizPrueba_(d);

  var t = String(d.t || '');
  if (!/^[a-f0-9]{20}$/.test(t)) return { ok: false, invalido: true, error: QUIZ_ERR_LINK };
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var props = PropertiesService.getScriptProperties();
    var crudo = props.getProperty('quiz_' + t);
    if (!crudo) return { ok: false, invalido: true, error: QUIZ_ERR_LINK };
    var st = JSON.parse(crudo);
    var ahora = Date.now() + (st.prueba && d.adelantarMs ? Number(d.adelantarMs) || 0 : 0);
    st.sucio = false;

    if (st.estado === 'curso' && d.log && Number(d.idx) === st.actual) st.logActual = quizLog_(d.log, st.actual);

    var aviso = '';
    if (d.accion === 'quizSeguir') {
      if (st.estado === 'nuevo') quizEmpezar_(st, ahora);
      else if (st.estado === 'curso') {
        quizVencidas_(st, ahora);
        if (st.estado === 'curso' && !st.inicio[st.actual]) st.inicio[st.actual] = ahora;
      }
    } else if (d.accion === 'quizResponder') {
      if (st.estado === 'curso') {
        quizVencidas_(st, ahora);
        var ini = st.inicio[st.actual], o = st.orden[st.actual];
        if (st.estado === 'curso' && d.nada === true && Number(d.idx) === st.actual && ini) {
          // La página avisa que se terminó el tiempo sin respuesta completa: se pasa a la próxima sin esperar el margen.
          if (ahora >= ini + quizPreg_(o).seg * 1000 - 3000) {
            quizRegistrar_(st, st.actual, o.k === 'dev' ? { puntos: null, texto: st.borr || '', vencida: true } : { puntos: 0, vencida: true },
              ini + quizPreg_(o).seg * 1000);
          }
        } else if (st.estado === 'curso' && Number(d.idx) === st.actual && ini) {
          var r = quizCorregir_(st, st.actual, d.r);
          if (r.error) return { ok: false, error: r.error };
          quizRegistrar_(st, st.actual, r, ahora);
        } else if (!quizYaRegistrada_(st, d)) {
          aviso = 'Esa respuesta llegó cuando ya se había terminado el tiempo.';
        }
      }
    } else if (d.accion === 'quizBorrador') {
      if (st.estado === 'curso' && Number(d.idx) === st.actual && st.orden[st.actual].k === 'dev') {
        st.borr = quizTexto_(d.texto, QUIZ.dev[st.orden[st.actual].i].max);
      }
    } else if (d.accion !== 'quizEstado') {
      return { ok: false, error: 'Acción desconocida.' };
    }

    if (st.estado === 'curso') quizVencidas_(st, ahora);
    var resp = quizVista_(st, ahora);
    if (aviso) resp.aviso = aviso;

    if (st.sucio) quizVolcar_(st, ahora);
    if (st.estado === 'fin') st = { t: st.t, nombre: st.nombre, email: st.email, estado: 'fin', prueba: st.prueba };
    delete st.sucio;
    props.setProperty('quiz_' + t, JSON.stringify(st));
    return resp;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Con mala señal la respuesta puede quedar guardada y perderse solo la contestación: la página la manda de nuevo.
 * Ese reintento no llegó tarde, así que no hay que avisarle al candidato que se le terminó el tiempo.
 */
function quizYaRegistrada_(st, d) {
  var previa = st.resp[Number(d.idx)];
  return d.nada === true || !!(previa && !previa.vencida);
}

function quizEmpezar_(st, ahora) {
  var v = st.forzarV || quizVersionMenosUsada_();
  var mc = QUIZ.mc.map(function (q, i) {
    var n = q.tipo === 'ordenar' ? q[v].items.length : q[v].opciones.length;
    var perm = []; for (var j = 0; j < n; j++) perm.push(j);
    return { k: 'mc', i: i, perm: q.ordenFijo ? perm : quizMezclar_(perm) };
  });
  st.v = v;
  st.orden = quizMezclar_(mc).concat(QUIZ.dev.map(function (q, i) { return { k: 'dev', i: i }; }));
  st.actual = 0;
  st.inicio = [ahora];
  st.resp = [];
  st.borr = '';
  st.estado = 'curso';
  st.empezo = ahora;
  st.sucio = true;
  st.recienEmpezado = true;
}

/** Marca como sin responder las preguntas cuyo tiempo (más el margen) ya pasó, y avanza. */
function quizVencidas_(st, ahora) {
  while (st.estado === 'curso') {
    var idx = st.actual, ini = st.inicio[idx];
    if (!ini) return;
    var o = st.orden[idx];
    var seg = quizPreg_(o).seg;
    if (ahora <= ini + seg * 1000 + QUIZ_GRACIA_MS[o.k]) return;
    var r = o.k === 'dev' ? { puntos: null, texto: st.borr || '', vencida: true } : { puntos: 0, vencida: true };
    quizRegistrar_(st, idx, r, ini + seg * 1000);
  }
}

function quizRegistrar_(st, idx, r, cuando) {
  var o = st.orden[idx];
  var log = (st.logActual && st.logActual.idx === idx) ? st.logActual : { sal: 0, fuera: 0, peg: 0, salto: 0 };
  r.seg = Math.max(0, Math.round((cuando - st.inicio[idx]) / 1000));
  r.sal = log.sal; r.fuera = log.fuera; r.peg = log.peg; r.salto = log.salto;
  st.resp[idx] = r;
  st.borr = '';
  st.logActual = null;
  st.actual = idx + 1;
  st.sucio = true;
  if (st.actual >= st.orden.length) { st.estado = 'fin'; st.termino = cuando; }
}

/** Valida la respuesta que mandó la página y calcula el puntaje (las posiciones llegan en el orden mostrado). */
function quizCorregir_(st, idx, r) {
  var o = st.orden[idx];
  if (o.k === 'dev') {
    var texto = quizTexto_(r, QUIZ.dev[o.i].max);
    return { puntos: null, texto: texto };
  }
  var q = QUIZ.mc[o.i], c = q[st.v];
  if (q.tipo === 'ordenar') {
    if (!Array.isArray(r) || r.length !== o.perm.length) return { error: 'Falta ordenar todos los problemas.' };
    var orig = r.map(function (x) { return o.perm[Number(x)]; });
    var vistos = {};
    for (var i = 0; i < orig.length; i++) {
      if (orig[i] === undefined || vistos[orig[i]]) return { error: 'Falta ordenar todos los problemas.' };
      vistos[orig[i]] = true;
    }
    var perfecto = orig.every(function (x, i) { return x === i; });
    var p = perfecto ? 3 : orig[0] === 0 ? 2 : orig[0] === 1 ? 1 : 0;
    return { puntos: p, eleccion: orig.map(function (x) { return x + 1; }).join(' → ') };
  }
  if (r === null || r === undefined || r === '') return { error: 'Elegí una opción.' };
  var j = o.perm[Number(r)];
  if (j === undefined) return { error: 'Elegí una opción.' };
  return { puntos: c.opciones[j][1], eleccion: c.opciones[j][0] };
}

/** Lo que ve la página: nunca incluye puntajes. */
function quizVista_(st, ahora) {
  var primer = String(st.nombre || '').split(' ')[0];
  var total = QUIZ.mc.length + QUIZ.dev.length;
  if (st.estado === 'nuevo') {
    var minutos = Math.round((QUIZ.mc.concat(QUIZ.dev).reduce(function (s, q) { return s + q.seg; }, 0)) / 60);
    return { ok: true, estado: 'nuevo', nombre: primer, total: total, nMc: QUIZ.mc.length, nDev: QUIZ.dev.length, minutos: minutos };
  }
  if (st.estado === 'fin') return { ok: true, estado: 'fin', nombre: primer };

  var idx = st.actual, o = st.orden[idx];
  if (!st.inicio[idx]) {
    if (o.k === 'dev' && idx > 0 && st.orden[idx - 1].k === 'mc') {
      return { ok: true, estado: 'parte2', nombre: primer, n: idx + 1, total: total, nDev: QUIZ.dev.length,
        minutosDev: Math.round(QUIZ.dev[0].seg / 60), maxDev: QUIZ.dev[0].max };
    }
    st.inicio[idx] = ahora;
  }
  var q = quizPreg_(o), preg;
  if (o.k === 'dev') {
    preg = { tipo: 'texto', texto: q[st.v], max: q.max, borrador: st.borr || '' };
  } else {
    var c = q[st.v];
    preg = q.tipo === 'ordenar'
      ? { tipo: 'ordenar', texto: c.texto, opciones: o.perm.map(function (j) { return c.items[j]; }) }
      : { tipo: 'opciones', texto: c.texto, tabla: c.tabla || null, opciones: o.perm.map(function (j) { return c.opciones[j][0]; }) };
  }
  preg.seg = q.seg;
  return { ok: true, estado: 'pregunta', nombre: primer, n: idx + 1, total: total, idx: idx, parte: o.k === 'mc' ? 1 : 2,
    pregunta: preg, restanteMs: Math.max(0, st.inicio[idx] + q.seg * 1000 - ahora) };
}

function quizPreg_(o) { return o.k === 'mc' ? QUIZ.mc[o.i] : QUIZ.dev[o.i]; }

function quizLog_(l, idx) {
  function n(x, max) { x = Math.round(Number(x) || 0); return Math.max(0, Math.min(x, max)); }
  return { idx: idx, sal: n(l.sal, 999), fuera: n(l.fuera, 86400), peg: n(l.peg, 999), salto: n(l.salto, 999) };
}

function quizTexto_(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
}

function quizMezclar_(a) {
  a = a.slice();
  for (var i = a.length - 1; i > 0; i--) {
    var j = Math.floor(Math.random() * (i + 1));
    var x = a[i]; a[i] = a[j]; a[j] = x;
  }
  return a;
}

function quizVersionMenosUsada_() {
  var cuenta = { A: 0, B: 0, C: 0 };
  var hoja = quizHoja_();
  var n = hoja.getLastRow();
  if (n > 1) {
    var filas = hoja.getRange(2, 1, n - 1, QC['VERSIÓN']).getValues();
    filas.forEach(function (f) {
      if (f[QC['NOMBRE'] - 1] !== QUIZ_NOMBRE_PRUEBA && cuenta[f[QC['VERSIÓN'] - 1]] !== undefined) cuenta[f[QC['VERSIÓN'] - 1]]++;
    });
  }
  var min = Math.min(cuenta.A, cuenta.B, cuenta.C);
  return quizMezclar_(['A', 'B', 'C'].filter(function (v) { return cuenta[v] === min; }))[0];
}

// ---------- Planilla ----------

function quizHoja_() {
  var cfg = asegurarSetup_();
  var ss = SpreadsheetApp.openById(cfg.sheetId);
  var hoja = ss.getSheetByName(QUIZ_HOJA);
  if (hoja) return hoja;
  hoja = ss.insertSheet(QUIZ_HOJA);
  if (hoja.getMaxColumns() < QUIZ_COLS.length) hoja.insertColumnsAfter(hoja.getMaxColumns(), QUIZ_COLS.length - hoja.getMaxColumns());
  hoja.getRange(1, 1, 1, QUIZ_COLS.length).setValues([QUIZ_COLS])
    .setFontWeight('bold').setFontColor('#ffffff').setBackground('#1e3a8a').setWrap(true).setVerticalAlignment('middle');
  hoja.setFrozenRows(1);
  hoja.setFrozenColumns(1);
  QUIZ_ANCHOS.forEach(function (w, i) { hoja.setColumnWidth(i + 1, w); });
  var filas = hoja.getMaxRows() - 1;
  hoja.getRange(2, 1, filas, QUIZ_COLS.length).setVerticalAlignment('top');
  hoja.getRange(2, QC['CELULAR'], filas, 1).setNumberFormat('@');
  hoja.getRange(2, QC['EMPEZÓ'], filas, 2).setNumberFormat('dd/mm hh:mm');
  ['D1', 'D2', 'D3', 'DETALLE'].forEach(function (c) { hoja.getRange(2, QC[c], filas, 1).setWrap(true); });
  var regla = SpreadsheetApp.newDataValidation().requireValueInList(['0', '1', '2', '3'], true).setAllowInvalid(false)
    .setHelpText('Nota de 0 a 3 (ver la guía en el encabezado)').build();
  ['NOTA D1', 'NOTA D2', 'NOTA D3'].forEach(function (c) {
    hoja.getRange(2, QC[c], filas, 1).setDataValidation(regla).setHorizontalAlignment('center').setBackground('#fff1cf');
    hoja.getRange(1, QC[c]).setNote(QUIZ_GUIA_NOTA);
  });
  hoja.getRange(2, QC['AUTOMÁTICO (de 27)'], filas, 1).setHorizontalAlignment('center');
  hoja.getRange(2, QC['TOTAL (de 36)'], filas, 1).setHorizontalAlignment('center').setFontWeight('bold');
  hoja.getRange(1, QC['MANDAR']).setNote('Abre WhatsApp con el mensaje y el link listos para mandarle al candidato. Después tildá ENVIADO.');
  hoja.getRange(1, QC['PEGADO / SALTOS']).setNote('Solo en las de desarrollo. Intentos de pegar: se bloquean, pero quedan anotados. ' +
    'Saltos: veces que apareció mucho texto de golpe (más de 30 letras juntas); un dictado por voz también puede dar un salto.');
  hoja.getRange(1, QC['SALIDAS DE LA PÁGINA']).setNote('Veces que salió de la página del cuestionario (cambió de pestaña o de aplicación) y cuánto tiempo estuvo afuera en total.');
  hoja.getRange(1, QC['AUTOMÁTICO (de 27)']).setNote('Suma de las 9 de opción múltiple (3, 2, 1 o 0 cada una). El candidato no ve el puntaje.');
  hoja.getRange(1, QC['TOTAL (de 36)']).setNote('Automático + tus tres notas de desarrollo.');
  hoja.getRange(1, QC['DETALLE']).setNote('Pregunta por pregunta: puntos, tiempo usado y qué eligió. Sirve para repreguntar en la entrevista.');
  return hoja;
}

/** Crea el código y la fila de QUIZ para cada postulación que todavía no tiene (una por mail). Devuelve cuántas creó. */
function quizSincronizar_() {
  var cfg = asegurarSetup_();
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var post = SpreadsheetApp.openById(cfg.sheetId).getSheetByName('Postulaciones');
    var hoja = quizHoja_();
    var tienen = {};
    if (hoja.getLastRow() > 1) {
      hoja.getRange(2, QC['EMAIL'], hoja.getLastRow() - 1, 1).getValues().forEach(function (f) { tienen[String(f[0]).toLowerCase()] = true; });
    }
    var n = post.getLastRow();
    if (n < 2) return 0;
    var filas = post.getRange(2, 1, n - 1, COLUMNAS.length).getValues();
    var props = PropertiesService.getScriptProperties();
    var nuevos = 0;
    filas.forEach(function (f) {
      var nombre = String(f[COL['NOMBRE Y APELLIDO'] - 1]).trim();
      var email = String(f[COL['EMAIL'] - 1]).trim().toLowerCase();
      if (!email || nombre === NOMBRE_PRUEBA || tienen[email]) return;
      tienen[email] = true;
      var t = quizCodigoNuevo_();
      props.setProperty('quiz_' + t, JSON.stringify({ t: t, nombre: nombre, email: email, estado: 'nuevo' }));
      quizAgregarFila_(hoja, t, nombre, String(f[COL['CELULAR'] - 1]), email);
      nuevos++;
    });
    return nuevos;
  } finally {
    lock.releaseLock();
  }
}

function quizCodigoNuevo_() {
  return Utilities.getUuid().replace(/-/g, '').slice(0, 20).toLowerCase();
}

function quizAgregarFila_(hoja, t, nombre, celular, email) {
  var fila = QUIZ_COLS.map(function () { return ''; });
  fila[QC['NOMBRE'] - 1] = seguro_(nombre);
  fila[QC['ESTADO'] - 1] = 'Sin empezar';
  fila[QC['LINK'] - 1] = QUIZ_LINK + t;
  fila[QC['CÓDIGO'] - 1] = t;
  fila[QC['EMAIL'] - 1] = seguro_(email);
  hoja.appendRow(fila);
  var r = hoja.getLastRow();
  hoja.getRange(r, QC['CELULAR']).setNumberFormat('@').setValue(celular);
  hoja.getRange(r, QC['ENVIADO']).insertCheckboxes();
  hoja.getRange(r, QC['TOTAL (de 36)']).setFormulaR1C1(
    '=IF(RC[-7]="";"";RC[-7]+N(RC[-5])+N(RC[-3])+N(RC[-1]))');
  var digitos = celular.replace(/\D/g, '');
  if (digitos.length >= 12) {
    var msg = 'Hola ' + nombre.split(' ')[0] + ', te escribimos de INGECO por tu postulación a Encargado/a de Mantenimiento. ' +
      'El siguiente paso es un cuestionario de unos 30 minutos, con tiempo por pregunta. Hacelo desde el celular o la compu ' +
      'cuando tengas un rato tranquilo y sin interrupciones: ' + QUIZ_LINK + t;
    hoja.getRange(r, QC['MANDAR']).setFormula('=HYPERLINK("https://wa.me/' + digitos + '?text=' +
      encodeURIComponent(msg).replace(/"/g, '%22') + '";"Mandar por WhatsApp")');
  }
}

function quizFilaDe_(hoja, t) {
  var n = hoja.getLastRow();
  if (n < 2) return 0;
  var c = hoja.getRange(2, QC['CÓDIGO'], n - 1, 1).createTextFinder(t).matchEntireCell(true).findNext();
  return c ? c.getRow() : 0;
}

/** Escribe el avance en la fila del candidato. No toca las columnas que completa Marcos (ENVIADO, NOTA D1-D3). */
function quizVolcar_(st, ahora) {
  var hoja = quizHoja_();
  var r = quizFilaDe_(hoja, st.t);
  if (!r) { console.error('Fila de QUIZ no encontrada para ' + st.t); return; }

  if (st.recienEmpezado) {
    QUIZ.dev.forEach(function (q) {
      hoja.getRange(r, QC[q.id]).setNote(q.id + ' · ' + q.tema + ' (versión ' + st.v + '):\n' + q[st.v]);
    });
    delete st.recienEmpezado;
  }

  var auto = 0, sal = 0, fuera = 0, peg = 0, salto = 0, detalle = [], textos = {};
  st.orden.forEach(function (o, i) {
    var r2 = st.resp[i];
    if (!r2) return;
    var q = quizPreg_(o);
    sal += r2.sal || 0; fuera += r2.fuera || 0;
    var linea = q.id + ' ' + q.tema + ' · ';
    if (o.k === 'mc') {
      auto += r2.puntos;
      linea += r2.vencida ? '0/3 · se le acabó el tiempo' : r2.puntos + '/3 · ' + r2.seg + ' s · «' + recortar_(r2.eleccion, 70) + '»';
    } else {
      peg += r2.peg || 0; salto += r2.salto || 0;
      textos[q.id] = r2.texto || '';
      linea += (r2.texto || '').length + ' caracteres · ' + Math.floor(r2.seg / 60) + ':' + ('0' + r2.seg % 60).slice(-2) + ' min' +
        (r2.vencida ? ' · se le acabó el tiempo (quedó lo último que escribió)' : '');
    }
    if (r2.sal) linea += ' · salió ' + r2.sal + (r2.sal === 1 ? ' vez' : ' veces');
    if (r2.peg) linea += ' · intentó pegar ' + r2.peg;
    if (r2.salto) linea += ' · ' + r2.salto + (r2.salto === 1 ? ' salto' : ' saltos');
    detalle.push(linea);
  });

  var estado = st.estado === 'fin' ? 'Terminado' : 'En curso (' + (st.actual + 1) + ' de ' + st.orden.length + ')';
  var fin = st.estado === 'fin' ? new Date(st.termino) : '';
  var minutos = Math.round(((st.termino || ahora) - st.empezo) / 6000) / 10;
  var bloque = [estado, st.v, new Date(st.empezo), fin, minutos,
    sal ? sal + (sal === 1 ? ' vez' : ' veces') + ' · ' + quizDuracion_(fuera) + ' afuera' : 'Ninguna',
    (peg || salto) ? [peg ? peg + ' intento' + (peg === 1 ? '' : 's') + ' de pegar' : '', salto ? salto + ' salto' + (salto === 1 ? '' : 's') : '']
      .filter(String).join(' · ') : 'Nada',
    auto, seguro_(textos.D1 || '')];
  hoja.getRange(r, QC['ESTADO'], 1, bloque.length).setValues([bloque]);
  hoja.getRange(r, QC['D2']).setValue(seguro_(textos.D2 || ''));
  hoja.getRange(r, QC['D3']).setValue(seguro_(textos.D3 || ''));
  hoja.getRange(r, QC['DETALLE']).setValue(detalle.join('\n'));
  var colorSal = sal >= 3 ? '#fbe6dc' : null;
  hoja.getRange(r, QC['SALIDAS DE LA PÁGINA']).setBackground(colorSal);
  hoja.getRange(r, QC['PEGADO / SALTOS']).setBackground((peg || salto) ? '#fbe6dc' : null);
}

function quizDuracion_(s) {
  return s < 60 ? s + ' s' : Math.floor(s / 60) + ' min ' + (s % 60) + ' s';
}

function recortar_(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

/** Link de prueba reiniciable (para Marcos y para probar el sistema). Pide la clave privada. */
function quizPrueba_(d) {
  if (String(d.clave || '') !== QUIZ_CLAVE_PRUEBA) return { ok: false, error: 'Clave incorrecta.' };
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var hoja = quizHoja_();
    var props = PropertiesService.getScriptProperties();
    var n = hoja.getLastRow(), r = 0, t = '';
    if (n > 1) {
      var c = hoja.getRange(2, QC['NOMBRE'], n - 1, 1).createTextFinder(QUIZ_NOMBRE_PRUEBA).matchEntireCell(true).findNext();
      if (c) { r = c.getRow(); t = String(hoja.getRange(r, QC['CÓDIGO']).getValue()); }
    }
    if (d.borrar) {
      if (r) { hoja.deleteRow(r); props.deleteProperty('quiz_' + t); }
      return { ok: true, borrado: !!r };
    }
    if (!r) {
      t = quizCodigoNuevo_();
      quizAgregarFila_(hoja, t, QUIZ_NOMBRE_PRUEBA, '', 'prueba@quiz');
      r = hoja.getLastRow();
    }
    var v = /^[ABC]$/.test(d.version || '') ? d.version : null;
    props.setProperty('quiz_' + t, JSON.stringify({ t: t, nombre: 'Prueba', email: 'prueba@quiz', estado: 'nuevo', prueba: true, forzarV: v }));
    hoja.getRange(r, QC['ESTADO'], 1, 9).setValues([['Sin empezar', '', '', '', '', '', '', '', '']]);
    hoja.getRange(r, QC['D2']).setValue('');
    hoja.getRange(r, QC['D3']).setValue('');
    hoja.getRange(r, QC['DETALLE']).setValue('');
    return { ok: true, link: QUIZ_LINK + t, t: t };
  } finally {
    lock.releaseLock();
  }
}
