/**
 * Quiz de perfiles para la búsqueda (trabajo.ingecosa.com.ar/quiz/?c=CODIGO).
 *
 * Acá está solo la mecánica. Las preguntas y a qué perfil suma cada opción están en privado/QuizPerfiles.gs, que se
 * sube al Apps Script con clasp pero NO al repo (es público). La clave de prueba sigue en privado/QuizContenido.gs.
 *
 * - Lo rinden solo los postulantes marcados en VERDE en la pestaña Postulaciones (quizSincronizar los pasa a la
 *   pestaña QUIZ PERFILES con su link personal; se conserva el código que ya tenían en la pestaña QUIZ).
 * - Antes de empezar hay que aceptar el uso de los datos (quizAceptar): queda la fecha y hora en ACEPTÓ DATOS y sin
 *   eso el servidor no deja empezar. La pregunta de práctica vive solo en la página: no llega acá.
 * - Se habilita solo en QUIZ_HORARIO. Se entra hasta ultimoIngreso; quien ya empezó puede terminar hasta cierre.
 * - El tiempo lo controla el servidor: si vence una pregunta queda sin responder (en las de desarrollo se guarda lo
 *   último que se escribió) y sigue la próxima. Una por vez, sin volver atrás; opciones mezcladas para cada uno.
 * - El candidato nunca recibe los perfiles. El estado de cada uno vive en Script Properties (quiz_<código>).
 * - Rinden todos a la vez: el candado cubre solo leer y guardar el estado; la planilla se escribe fuera del candado.
 */

var QUIZ_HORARIO = {
  abre: '2027-01-04T19:00:00-03:00',
  ultimoIngreso: '2027-01-04T19:30:00-03:00',
  cierre: '2027-01-04T20:05:00-03:00', // 5 minutos de margen para quien entra a las 19:30
  texto: 'el lunes 4/01 a las 19:00',
  textoIngreso: '19:30'
};
var QUIZ_HOJA = 'QUIZ PERFILES';
var QUIZ_HOJA_VIEJA = 'QUIZ';
var QUIZ_LINK = 'https://trabajo.ingecosa.com.ar/quiz/?c=';
var QUIZ_COLS = ['NOMBRE', 'CELULAR', 'ESTADO', 'EMPEZÓ', 'TERMINÓ', 'MINUTOS', 'PERFIL', 'PLANIFICADOR', 'EJECUTOR',
  'ANALISTA', 'COORDINADOR', 'SIN RESPONDER', 'SALIDAS DE LA PÁGINA', 'PEGADO / SALTOS', 'D1', 'D2', 'D3', 'D4',
  'DETALLE', 'NOTAS', 'LINK', 'CÓDIGO', 'EMAIL', 'ACEPTÓ DATOS'];
var QUIZ_ANCHOS = [190, 140, 150, 100, 100, 75, 230, 105, 90, 90, 115, 95, 150, 150, 320, 320, 320, 320, 420, 220, 120, 100, 200, 130];
var QC = {}; QUIZ_COLS.forEach(function (c, i) { QC[c] = i + 1; });
var QUIZ_PERFIL = { P: 'Planificador', E: 'Ejecutor', A: 'Analista', C: 'Coordinador' };
var QUIZ_GRACIA_MS = { mc: 8000, dev: 20000 }; // margen por la demora de la red al enviar justo al final
var QUIZ_NOMBRE_PRUEBA = 'PRUEBA Quiz (borrar)';
var QUIZ_ERR_LINK = 'Este link no es válido. Revisá que lo hayas copiado completo del mensaje que te mandamos.';

function quizAccion_(d) {
  if (typeof PERFILES_QUIZ === 'undefined') return { ok: false, error: 'El cuestionario no está disponible en este momento.' };
  if (d.accion === 'quizSincronizar') return { ok: true, nuevos: quizSincronizar_() };
  if (d.accion === 'quizPrueba') return quizPrueba_(d);
  if (d.accion === 'quizFicha') return quizClaveOk_(d) ? quizFicha_() : { ok: false, error: 'Clave incorrecta.' }; // ver QuizFicha.gs

  var t = String(d.t || '');
  if (!/^[a-f0-9]{20}$/.test(t)) return { ok: false, invalido: true, error: QUIZ_ERR_LINK };
  var props = PropertiesService.getScriptProperties();
  var lock = LockService.getScriptLock();
  var st, resp, volcar, ahora;
  lock.waitLock(20000);
  try {
    var crudo = props.getProperty('quiz_' + t);
    st = crudo ? JSON.parse(crudo) : null;
    if (!st || !st.perfil) return { ok: false, invalido: true, error: QUIZ_ERR_LINK };
    ahora = st.prueba && d.ahoraPrueba ? Number(d.ahoraPrueba) : Date.now();
    var conHorario = !st.prueba || !!d.ahoraPrueba;
    resp = quizPaso_(st, d, ahora, conHorario);
    volcar = st.sucio || (st.estado === 'fin' && !st.volcado);
    delete st.sucio;
    var nuevo = JSON.stringify(st);
    if (nuevo !== crudo) props.setProperty('quiz_' + t, nuevo);
  } finally {
    lock.releaseLock();
  }
  if (volcar) {
    // Si la planilla falla, la respuesta ya quedó guardada: se reintenta en la próxima llamada o con quizVolcarTodo.
    try {
      quizVolcar_(st, ahora);
      if (st.estado === 'fin') {
        st.volcado = true;
        props.setProperty('quiz_' + t, JSON.stringify(st)); // terminado: ya no cambia más
      }
    } catch (err) { console.error('quizVolcar_ ' + t + ': ' + (err && err.stack || err)); }
  }
  return resp;
}

/** Un pedido de la página: actualiza st y devuelve lo que se ve. No toca la planilla. */
function quizPaso_(st, d, ahora, conHorario) {
  if (st.estado === 'curso' && d.log && Number(d.idx) === st.actual) st.logActual = quizLog_(d.log, st.actual);

  if (st.estado === 'nuevo' && conHorario) {
    var primer = quizPrimerNombre_(st);
    var abre = new Date(QUIZ_HORARIO.abre).getTime();
    if (ahora < abre) return { ok: true, estado: 'espera', nombre: primer, cuando: QUIZ_HORARIO.texto, hasta: QUIZ_HORARIO.textoIngreso, faltanMs: abre - ahora };
    // Quien aceptó a tiempo puede terminar de leer las instrucciones y la práctica aunque pase la hora de ingreso.
    if (ahora > new Date(st.acepto ? QUIZ_HORARIO.cierre : QUIZ_HORARIO.ultimoIngreso).getTime()) return { ok: true, estado: 'cerrado', nombre: primer, hasta: QUIZ_HORARIO.textoIngreso };
  }

  var aviso = '';
  if (d.accion === 'quizAceptar') {
    if (st.estado === 'nuevo' && !st.acepto) {
      if (d.acepto !== true) return { ok: false, error: 'Para seguir tenés que marcar la casilla de aceptación.' };
      st.acepto = ahora;
      st.sucio = true;
    }
  } else if (d.accion === 'quizSeguir') {
    if (st.estado === 'nuevo') {
      if (!st.acepto) return { ok: false, error: 'Antes de empezar tenés que aceptar el uso de tus datos. Tocá "Probar de nuevo".' };
      quizEmpezar_(st, ahora);
    } else if (st.estado === 'curso') {
      quizVencidas_(st, ahora, conHorario);
      if (st.estado === 'curso' && !st.inicio[st.actual]) st.inicio[st.actual] = ahora;
    }
  } else if (d.accion === 'quizResponder') {
    if (st.estado === 'curso') {
      quizVencidas_(st, ahora, conHorario);
      var ini = st.inicio[st.actual], o = st.orden[st.actual];
      if (st.estado === 'curso' && d.nada === true && Number(d.idx) === st.actual && ini) {
        // La página avisa que se terminó el tiempo sin respuesta: se pasa a la próxima sin esperar el margen.
        if (ahora >= ini + quizPreg_(o).seg * 1000 - 3000) {
          quizRegistrar_(st, st.actual, quizVencida_(st, o), ini + quizPreg_(o).seg * 1000);
        }
      } else if (st.estado === 'curso' && Number(d.idx) === st.actual && ini) {
        var r = quizLeer_(st, st.actual, d.r);
        if (r.error) return { ok: false, error: r.error };
        quizRegistrar_(st, st.actual, r, ahora);
      } else if (!quizYaRegistrada_(st, d)) {
        aviso = 'Esa respuesta llegó cuando ya se había terminado el tiempo.';
      }
    }
  } else if (d.accion === 'quizBorrador') {
    if (st.estado === 'curso' && Number(d.idx) === st.actual && st.orden[st.actual].k === 'dev') {
      quizVencidas_(st, ahora, conHorario);
      if (st.estado === 'curso' && Number(d.idx) === st.actual) st.borr = quizTexto_(d.texto, PERFILES_QUIZ.dev[st.orden[st.actual].i].max);
    }
  } else if (d.accion !== 'quizEstado') {
    return { ok: false, error: 'Acción desconocida.' };
  }

  if (st.estado === 'curso') quizVencidas_(st, ahora, conHorario);
  var resp = quizVista_(st, ahora);
  if (aviso) resp.aviso = aviso;
  return resp;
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
  var mc = PERFILES_QUIZ.mc.map(function (q, i) {
    return { k: 'mc', i: i, perm: quizMezclar_(q.opciones.map(function (x, j) { return j; })) };
  });
  st.orden = mc.concat(PERFILES_QUIZ.dev.map(function (q, i) { return { k: 'dev', i: i }; }));
  st.actual = 0;
  st.inicio = [ahora];
  st.resp = [];
  st.borr = '';
  st.estado = 'curso';
  st.empezo = ahora;
  st.sucio = true;
}

function quizVencida_(st, o) {
  return o.k === 'dev' ? { texto: st.borr || '', vencida: true } : { vencida: true };
}

/** Marca como sin responder las preguntas cuyo tiempo (más el margen) ya pasó, y avanza. Al cierre termina todo. */
function quizVencidas_(st, ahora, conHorario) {
  var cierre = conHorario ? new Date(QUIZ_HORARIO.cierre).getTime() : Infinity;
  while (st.estado === 'curso') {
    var idx = st.actual, ini = st.inicio[idx], o = st.orden[idx];
    if (ahora > cierre) {
      if (!ini) st.inicio[idx] = cierre;
      quizRegistrar_(st, idx, quizVencida_(st, o), cierre);
      continue;
    }
    if (!ini) return;
    var seg = quizPreg_(o).seg;
    if (ahora <= ini + seg * 1000 + QUIZ_GRACIA_MS[o.k]) return;
    quizRegistrar_(st, idx, quizVencida_(st, o), ini + seg * 1000);
  }
}

function quizRegistrar_(st, idx, r, cuando) {
  var log = (st.logActual && st.logActual.idx === idx) ? st.logActual : { sal: 0, fuera: 0, peg: 0, salto: 0 };
  r.seg = Math.max(0, Math.min(quizPreg_(st.orden[idx]).seg, Math.round((cuando - st.inicio[idx]) / 1000)));
  r.sal = log.sal; r.fuera = log.fuera; r.peg = log.peg; r.salto = log.salto;
  st.resp[idx] = r;
  st.borr = '';
  st.logActual = null;
  st.actual = idx + 1;
  st.sucio = true;
  if (st.actual >= st.orden.length) { st.estado = 'fin'; st.termino = cuando; }
}

/** Valida la respuesta que mandó la página (la posición llega en el orden mostrado). */
function quizLeer_(st, idx, r) {
  var o = st.orden[idx];
  if (o.k === 'dev') return { texto: quizTexto_(r, PERFILES_QUIZ.dev[o.i].max) };
  if (r === null || r === undefined || r === '') return { error: 'Elegí una opción.' };
  var j = o.perm[Number(r)];
  if (j === undefined) return { error: 'Elegí una opción.' };
  return { op: j };
}

/** Suma por perfil. Si los dos primeros quedan a 1 punto o menos, es mixto. */
function quizPerfil_(resp, orden) {
  var s = { P: 0, E: 0, A: 0, C: 0 }, sin = 0;
  orden.forEach(function (o, i) {
    if (o.k !== 'mc' || !resp[i]) return;
    if (resp[i].op === undefined) sin++; else s[PERFILES_QUIZ.mc[o.i].opciones[resp[i].op][0]]++;
  });
  var l = Object.keys(s).sort(function (a, b) { return s[b] - s[a]; });
  var nombres = function (ks) { return ks.map(function (k) { return QUIZ_PERFIL[k]; }).join(' / '); };
  var segundos = l.slice(1).filter(function (k) { return s[k] === s[l[1]]; });
  var texto = s[l[0]] === 0 ? 'Sin respuestas'
    : s[l[0]] - s[l[1]] <= 1 && s[l[1]] > 0 ? 'Mixto: ' + nombres([l[0]].concat(segundos))
    : nombres([l[0]]) + (s[l[1]] > 0 ? ' · secundario: ' + nombres(segundos) : '');
  return { suma: s, sin: sin, texto: texto };
}

function quizPrimerNombre_(st) {
  var p = String(st.nombre || '').trim().split(' ')[0].toLowerCase();
  return p.charAt(0).toUpperCase() + p.slice(1);
}

/** Lo que ve la página: nunca incluye los perfiles. */
function quizVista_(st, ahora) {
  var primer = quizPrimerNombre_(st), Q = PERFILES_QUIZ;
  var total = Q.mc.length + Q.dev.length;
  if (st.estado === 'nuevo') return { ok: true, estado: 'nuevo', nombre: primer, acepto: !!st.acepto };
  if (st.estado === 'fin') return { ok: true, estado: 'fin', nombre: primer };

  var idx = st.actual, o = st.orden[idx];
  if (!st.inicio[idx]) {
    if (o.k === 'dev' && idx > 0 && st.orden[idx - 1].k === 'mc') {
      return { ok: true, estado: 'parte2', nombre: primer, n: idx + 1, total: total, nDev: Q.dev.length };
    }
    st.inicio[idx] = ahora;
  }
  var q = quizPreg_(o);
  var preg = o.k === 'dev'
    ? { tipo: 'texto', texto: q.texto, max: q.max, borrador: st.borr || '' }
    : { tipo: 'opciones', texto: q.texto, opciones: o.perm.map(function (j) { return q.opciones[j][1]; }) };
  preg.seg = q.seg;
  return { ok: true, estado: 'pregunta', nombre: primer, n: idx + 1, total: total, idx: idx, parte: o.k === 'mc' ? 1 : 2,
    pregunta: preg, restanteMs: Math.max(0, st.inicio[idx] + q.seg * 1000 - ahora) };
}

function quizPreg_(o) { return o.k === 'mc' ? PERFILES_QUIZ.mc[o.i] : PERFILES_QUIZ.dev[o.i]; }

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

// ---------- Planilla ----------

function quizHoja_() {
  var cfg = asegurarSetup_();
  var ss = SpreadsheetApp.openById(cfg.sheetId);
  var hoja = ss.getSheetByName(QUIZ_HOJA);
  if (hoja) { quizColumnaAcepto_(hoja); return hoja; }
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
  ['PERFIL', 'D1', 'D2', 'D3', 'D4', 'DETALLE', 'NOTAS'].forEach(function (c) { hoja.getRange(2, QC[c], filas, 1).setWrap(true); });
  PERFILES_QUIZ.dev.forEach(function (q) { hoja.getRange(1, QC[q.id]).setNote(q.id + ' · ' + q.tema + ':\n' + q.texto); });
  hoja.getRange(1, QC['PERFIL']).setNote('Perfil con más respuestas y el que le sigue. Si quedan a 1 punto o menos, es mixto. No hay respuestas correctas.');
  hoja.getRange(1, QC['PEGADO / SALTOS']).setNote('Solo en las de desarrollo. Intentos de pegar: se bloquean, pero quedan anotados. ' +
    'Saltos: veces que apareció mucho texto de golpe (más de 30 letras juntas); un dictado por voz también puede dar un salto.');
  hoja.getRange(1, QC['SALIDAS DE LA PÁGINA']).setNote('Veces que salió de la página del cuestionario (cambió de pestaña o de aplicación) y cuánto tiempo estuvo afuera en total.');
  hoja.getRange(1, QC['DETALLE']).setNote('Pregunta por pregunta: perfil, tiempo usado y qué eligió. Sirve para repreguntar en la entrevista.');
  quizColumnaAcepto_(hoja);
  return hoja;
}

/** Deja lista la columna ACEPTÓ DATOS, también si la pestaña se creó antes de que existiera. Va última para no mover las demás. */
function quizColumnaAcepto_(hoja) {
  var c = QC['ACEPTÓ DATOS'];
  if (hoja.getMaxColumns() < c) hoja.insertColumnsAfter(hoja.getMaxColumns(), c - hoja.getMaxColumns());
  var titulo = hoja.getRange(1, c);
  if (titulo.getNote()) return;
  titulo.setValue('ACEPTÓ DATOS').setFontWeight('bold').setFontColor('#ffffff').setBackground('#1e3a8a').setWrap(true).setVerticalAlignment('middle')
    .setNote('Fecha y hora en que aceptó el uso de sus datos para este proceso de selección (Ley 25.326). Sin aceptar no puede empezar.');
  hoja.setColumnWidth(c, QUIZ_ANCHOS[c - 1]);
  hoja.getRange(2, c, hoja.getMaxRows() - 1, 1).setNumberFormat('dd/mm/yyyy hh:mm:ss').setVerticalAlignment('top');
}

/** ¿El color de fondo (#rrggbb) es verde? Sirve para cualquier tono; el amarillo y el rojo no pasan. */
function quizEsVerde_(hex) {
  var m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  if (!m) return false;
  var r = parseInt(m[1], 16), g = parseInt(m[2], 16), b = parseInt(m[3], 16);
  return g > r + 15 && g > b + 15;
}

/** Pasa a QUIZ PERFILES a los postulantes marcados en verde que todavía no están (uno por mail). Devuelve cuántos sumó. */
function quizSincronizar_() {
  if (typeof PERFILES_QUIZ === 'undefined') return 0;
  var cfg = asegurarSetup_();
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var ss = SpreadsheetApp.openById(cfg.sheetId);
    var post = ss.getSheetByName('Postulaciones');
    var n = post.getLastRow();
    if (n < 2) return 0;
    var hoja = quizHoja_(), tienen = {}, viejos = {};
    if (hoja.getLastRow() > 1) {
      hoja.getRange(2, QC['EMAIL'], hoja.getLastRow() - 1, 1).getValues().forEach(function (f) { tienen[String(f[0]).toLowerCase()] = true; });
    }
    var vieja = ss.getSheetByName(QUIZ_HOJA_VIEJA);
    if (vieja && vieja.getLastRow() > 1) {
      var v = vieja.getDataRange().getValues(), cE = v[0].indexOf('EMAIL'), cC = v[0].indexOf('CÓDIGO');
      if (cE >= 0 && cC >= 0) v.slice(1).forEach(function (f) { viejos[String(f[cE]).toLowerCase()] = String(f[cC]); });
    }
    var filas = post.getRange(2, 1, n - 1, COLUMNAS.length).getValues();
    var fondos = post.getRange(2, COL['NOMBRE Y APELLIDO'], n - 1, 1).getBackgrounds();
    var props = PropertiesService.getScriptProperties();
    var nuevos = 0;
    filas.forEach(function (f, i) {
      var nombre = String(f[COL['NOMBRE Y APELLIDO'] - 1]).trim();
      var email = String(f[COL['EMAIL'] - 1]).trim().toLowerCase();
      if (!email || nombre === NOMBRE_PRUEBA || tienen[email] || !quizEsVerde_(fondos[i][0])) return;
      tienen[email] = true;
      var t = /^[a-f0-9]{20}$/.test(viejos[email] || '') ? viejos[email] : quizCodigoNuevo_();
      props.setProperty('quiz_' + t, JSON.stringify({ t: t, nombre: nombre, email: email, estado: 'nuevo', perfil: true }));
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
  fila[QC['CÓDIGO'] - 1] = "'" + t; // con apóstrofo: un código tipo 123e45 se leería como número
  fila[QC['EMAIL'] - 1] = seguro_(email);
  hoja.appendRow(fila);
  hoja.getRange(hoja.getLastRow(), QC['CELULAR']).setNumberFormat('@').setValue(celular);
}

function quizFilaDe_(hoja, t) {
  var n = hoja.getLastRow();
  if (n < 2) return 0;
  var c = hoja.getRange(2, QC['CÓDIGO'], n - 1, 1).createTextFinder(t).matchEntireCell(true).findNext();
  return c ? c.getRow() : 0;
}

/** Columnas ESTADO a DETALLE de la fila del candidato. */
function quizBloque_(st, ahora) {
  var sal = 0, fuera = 0, peg = 0, salto = 0, detalle = [], textos = {};
  st.orden.forEach(function (o, i) {
    var r = st.resp[i];
    if (!r) return;
    var q = quizPreg_(o);
    sal += r.sal || 0; fuera += r.fuera || 0;
    var linea = q.id + ' ' + q.tema + ' · ';
    if (o.k === 'mc') {
      linea += r.op === undefined ? 'sin responder (se le acabó el tiempo)'
        : QUIZ_PERFIL[q.opciones[r.op][0]] + ' · ' + r.seg + ' s · «' + recortar_(q.opciones[r.op][1], 70) + '»';
    } else {
      peg += r.peg || 0; salto += r.salto || 0;
      textos[q.id] = r.texto || '';
      linea += (r.texto || '').length + ' caracteres · ' + Math.floor(r.seg / 60) + ':' + ('0' + r.seg % 60).slice(-2) + ' min' +
        (r.vencida ? ' · se le acabó el tiempo (quedó lo último que escribió)' : '');
    }
    if (r.sal) linea += ' · salió ' + r.sal + (r.sal === 1 ? ' vez' : ' veces');
    if (r.peg) linea += ' · intentó pegar ' + r.peg;
    if (r.salto) linea += ' · ' + r.salto + (r.salto === 1 ? ' salto' : ' saltos');
    detalle.push(linea);
  });
  var pf = quizPerfil_(st.resp, st.orden), fin = st.estado === 'fin';
  return [fin ? 'Terminado' : 'En curso (' + (st.actual + 1) + ' de ' + st.orden.length + ')',
    new Date(st.empezo), fin ? new Date(st.termino) : '', Math.round(((st.termino || ahora) - st.empezo) / 6000) / 10,
    fin || st.actual >= PERFILES_QUIZ.mc.length ? pf.texto : '', pf.suma.P, pf.suma.E, pf.suma.A, pf.suma.C, pf.sin,
    sal ? sal + (sal === 1 ? ' vez' : ' veces') + ' · ' + quizDuracion_(fuera) + ' afuera' : 'Ninguna',
    [peg ? peg + ' intento' + (peg === 1 ? '' : 's') + ' de pegar' : '', salto ? salto + ' salto' + (salto === 1 ? '' : 's') : '']
      .filter(String).join(' · ') || 'Nada',
    seguro_(textos.D1 || ''), seguro_(textos.D2 || ''), seguro_(textos.D3 || ''), seguro_(textos.D4 || ''), detalle.join('\n')];
}

/** Escribe el avance en la fila del candidato. No toca NOTAS. */
function quizVolcar_(st, ahora) {
  var hoja = quizHoja_();
  var r = quizFilaDe_(hoja, st.t);
  if (!r) throw new Error('Fila no encontrada en ' + QUIZ_HOJA);
  if (st.acepto) hoja.getRange(r, QC['ACEPTÓ DATOS']).setValue(new Date(st.acepto));
  if (st.estado === 'nuevo') { hoja.getRange(r, QC['ESTADO']).setValue('Aceptó, sin empezar'); return; }
  var bloque = quizBloque_(st, ahora);
  hoja.getRange(r, QC['ESTADO'], 1, bloque.length).setValues([bloque]);
}

/** Para correr a mano después del cierre: termina a los que quedaron a medias y reescribe todas las filas. */
function quizVolcarTodo() {
  var props = PropertiesService.getScriptProperties(), todas = props.getProperties(), ahora = Date.now();
  Object.keys(todas).forEach(function (k) {
    if (k.indexOf('quiz_') !== 0) return;
    var st = JSON.parse(todas[k]);
    if (!st.perfil || (st.estado === 'nuevo' && !st.acepto)) return;
    if (st.estado === 'curso') {
      quizVencidas_(st, ahora, !st.prueba);
      delete st.sucio;
      props.setProperty(k, JSON.stringify(st));
    }
    quizVolcar_(st, ahora);
  });
}

function quizDuracion_(s) {
  return s < 60 ? s + ' s' : Math.floor(s / 60) + ' min ' + (s % 60) + ' s';
}

function recortar_(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

/** Link de prueba reiniciable, sin horario (para Marcos y para probar el sistema). Pide la clave privada. */
function quizPrueba_(d) {
  if (!quizClaveOk_(d)) return { ok: false, error: 'Clave incorrecta.' };
  return quizLinkPrueba_(!!d.borrar);
}

function quizClaveOk_(d) { return typeof QUIZ_CLAVE_PRUEBA !== 'undefined' && String(d.clave || '') === QUIZ_CLAVE_PRUEBA; }

/** Desde el editor de Apps Script: deja el link de prueba listo para usar y lo muestra en el registro. */
function crearLinkDePrueba() { console.log(quizLinkPrueba_(false).link); }

function quizLinkPrueba_(borrar) {
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var hoja = quizHoja_();
    var props = PropertiesService.getScriptProperties();
    var n = hoja.getLastRow();
    var c = n > 1 ? hoja.getRange(2, QC['NOMBRE'], n - 1, 1).createTextFinder(QUIZ_NOMBRE_PRUEBA).matchEntireCell(true).findNext() : null;
    if (c) {
      props.deleteProperty('quiz_' + String(hoja.getRange(c.getRow(), QC['CÓDIGO']).getValue()));
      hoja.deleteRow(c.getRow());
    }
    if (borrar) return { ok: true, borrado: !!c };
    var t = quizCodigoNuevo_();
    quizAgregarFila_(hoja, t, QUIZ_NOMBRE_PRUEBA, '', 'prueba@quiz');
    props.setProperty('quiz_' + t, JSON.stringify({ t: t, nombre: 'Prueba', email: 'prueba@quiz', estado: 'nuevo', prueba: true, perfil: true }));
    return { ok: true, link: QUIZ_LINK + t, t: t };
  } finally {
    lock.releaseLock();
  }
}
