/**
 * Búsquedas INGECO — recibe postulaciones desde trabajo.ingecosa.com.ar.
 *
 * Cada postulación queda como una fila en la planilla "Búsquedas INGECO — Postulaciones"
 * y el CV (PDF) en la carpeta "Búsquedas INGECO" de Drive (junto a la planilla), en una subcarpeta por puesto.
 * Nada sale por mail: se revisa en la planilla (columna ESTADO con desplegable).
 *
 * La planilla y la carpeta se crean solas en la primera postulación (o corriendo setup() a mano).
 * Para abrir otra búsqueda: agregar el puesto en PUESTOS y una página nueva en docs/.
 */

var PUESTOS = {
  mantenimiento: 'Encargado/a de Mantenimiento (Ing. Industrial)'
};

// Hasta cuándo se reciben postulaciones de cada puesto (hora de Argentina). La página muestra la misma fecha.
var CIERRES = {
  mantenimiento: { hasta: '2026-12-23T23:59:59-03:00', texto: 'el miércoles 23/12 a las 23:59' }
};
// Margen para quien ya estaba completando el formulario a la hora del cierre (subir el CV puede tardar).
var TOLERANCIA_MIN = 10;

function cerrada_(puesto, ahora) {
  var c = CIERRES[puesto];
  if (!c) return null;
  var limite = new Date(new Date(c.hasta).getTime() + TOLERANCIA_MIN * 60000);
  return ahora > limite ? 'La búsqueda cerró ' + c.texto + '. ¡Gracias por tu interés en INGECO!' : null;
}

// Valores permitidos: los mismos botones que muestra el formulario. Si llega otra cosa, se rechaza.
var OPCIONES = {
  zona: ['Gran San Miguel de Tucumán', 'Interior de Tucumán', 'Otra provincia'],
  formacion: ['Ingeniero/a industrial recibido/a', 'Estudiante avanzado/a de Ing. Industrial', 'Otra ingeniería', 'Otra formación'],
  experiencia: ['Sin experiencia', 'Menos de 2 años', '2 a 5 años', 'Más de 5 años'],
  pesados: ['Sí', 'No'],
  usoIa: ['Sí, a diario', 'Sí, a veces', 'No']
};
var HERRAMIENTAS_IA = ['ChatGPT', 'Claude', 'Gemini', 'Microsoft Copilot', 'Otra'];

var ESTADOS = ['Nueva', 'Revisada', 'Entrevista', 'Descartada', 'Contratada'];

var COLUMNAS = ['FECHA', 'PUESTO', 'NOMBRE Y APELLIDO', 'CELULAR', 'EMAIL', 'ZONA', 'FORMACIÓN',
  'EXPERIENCIA EN MANTENIMIENTO', 'EQUIPOS PESADOS', 'USO DE IA', 'HERRAMIENTAS DE IA', 'PARA QUÉ USA IA',
  'LINKEDIN', 'MENSAJE', 'CV', 'ESTADO', 'NOTAS'];
var ANCHOS = [140, 230, 200, 150, 220, 180, 230, 170, 110, 110, 190, 320, 200, 320, 80, 110, 220];
var COL = {}; COLUMNAS.forEach(function (c, i) { COL[c] = i + 1; });

var MAX_CV_BYTES = 5 * 1024 * 1024;
var TOPE_DIARIO = 150; // freno contra envíos automáticos (150 × 5 MB como máximo por día)
var NOMBRE_PRUEBA = 'PRUEBA Sistema (borrar)';

function doGet() {
  return json_({ ok: true, servicio: 'busquedas-ingeco' });
}

function doPost(e) {
  var datos;
  try {
    datos = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'No pudimos leer el formulario. Recargá la página y probá de nuevo.' });
  }
  try {
    if (datos.accion === 'ping') return json_({ ok: true });
    if (datos.accion === 'postular') return json_(postular_(datos));
    if (datos.accion === 'probar') return json_(probar_(datos));
    if (/^quiz/.test(String(datos.accion))) return json_(quizAccion_(datos)); // ver Quiz.gs
    return json_({ ok: false, error: 'Acción desconocida.' });
  } catch (err) {
    console.error(err && err.stack || err);
    if (/^quiz/.test(String(datos.accion))) return json_({ ok: false, error: 'Tuvimos un problema de conexión. Probá de nuevo en unos segundos: el tiempo de la pregunta no se pierde por esto.' });
    return json_({ ok: false, error: 'Tuvimos un problema guardando tu postulación. Probá de nuevo en unos minutos.' });
  }
}

function postular_(d) {
  // Trampas para robots: un campo oculto que una persona nunca completa y un tiempo mínimo en la página.
  if (d.web) return { ok: true };
  if (Number(d.segundos) < 4) return { ok: true };

  var cierre = cerrada_(String(d.puesto || ''), new Date());
  if (cierre) return { ok: false, cerrada: true, error: cierre };

  var cache = CacheService.getScriptCache();
  var claveDia = 'n_' + Utilities.formatDate(new Date(), 'America/Argentina/Buenos_Aires', 'yyyyMMdd');
  var enviadosHoy = Number(cache.get(claveDia) || 0);
  if (enviadosHoy >= TOPE_DIARIO) return { ok: false, error: 'Recibimos muchas postulaciones hoy. Probá de nuevo mañana.' };

  var p = validar_(d);
  if (p.error) return { ok: false, error: p.error };

  var cfg = asegurarSetup_();
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var hoja = SpreadsheetApp.openById(cfg.sheetId).getSheetByName('Postulaciones');
    alinearPlanilla_(hoja, cfg);
    var notas = repetida_(hoja, p);

    var carpeta = carpetaPuesto_(cfg.folderId, PUESTOS[p.puesto]);
    var fecha = new Date();
    var nombreArchivo = p.nombre + ' - CV - ' + Utilities.formatDate(fecha, 'America/Argentina/Buenos_Aires', 'yyyy-MM-dd HH.mm') + '.pdf';
    var archivo = carpeta.createFile(Utilities.newBlob(p.cvBytes, 'application/pdf', nombreArchivo));

    hoja.appendRow(filaDe_(fecha, p, notas));
    var n = hoja.getLastRow();
    hoja.getRange(n, COL['CV']).setFormula('=HYPERLINK("' + archivo.getUrl() + '";"Ver CV")');
    hoja.getRange(n, COL['CELULAR']).setNumberFormat('@').setValue(p.celularVisible);
  } finally {
    lock.releaseLock();
  }
  cache.put(claveDia, String(enviadosHoy + 1), 60 * 60 * 26);
  // Código del quiz para la entrevista (pestaña QUIZ). Si falla, la postulación ya quedó guardada igual.
  try { quizSincronizar_(); } catch (err) { console.error('quizSincronizar_: ' + (err && err.stack || err)); }
  return { ok: true };
}

function filaDe_(fecha, p, notas) {
  return [fecha, PUESTOS[p.puesto], p.nombre, p.celularVisible, p.email, p.zona, p.formacion,
    p.experiencia, p.pesados, p.usoIa, p.herramientasIa, p.iaParaQue,
    p.linkedin, p.mensaje, '', 'Nueva', notas].map(seguro_);
}

/** Valida y alinea la planilla, pero NO guarda nada: sirve para probar el sistema sin dejar filas. */
function probar_(d) {
  // ahoraPrueba permite simular otra hora para probar el cierre sin esperar a la fecha.
  var ahora = d.ahoraPrueba ? new Date(d.ahoraPrueba) : new Date();
  var cierre = cerrada_(String(d.puesto || ''), ahora);
  if (cierre) return { ok: false, cerrada: true, error: cierre };
  var p = validar_(d);
  if (p.error) return { ok: false, error: p.error };
  var cfg = asegurarSetup_();
  var hoja = SpreadsheetApp.openById(cfg.sheetId).getSheetByName('Postulaciones');
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { alinearPlanilla_(hoja, cfg); } finally { lock.releaseLock(); }
  var fila = filaDe_(new Date(), p, '');
  var vista = {};
  COLUMNAS.forEach(function (c, i) { vista[c] = fila[i]; });
  return { ok: true, prueba: true, fila: vista };
}

function validar_(d) {
  var p = {};
  p.puesto = String(d.puesto || '');
  if (!PUESTOS[p.puesto]) return { error: 'Esta búsqueda ya no está abierta.' };

  p.nombre = limpiar_(d.nombre, 80);
  if (p.nombre.split(' ').filter(String).length < 2) return { error: 'Escribí tu nombre y apellido.' };

  var cel = String(d.celular || '').replace(/\D/g, '').replace(/^549?/, '').replace(/^0/, '');
  if (cel.length !== 10) return { error: 'Revisá el celular: tienen que ser 10 números con la característica, sin 0 ni 15.' };
  p.celularVisible = '+54 9 ' + cel.slice(0, 3) + ' ' + cel.slice(3, 6) + '-' + cel.slice(6);

  p.email = limpiar_(d.email, 120).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(p.email)) return { error: 'Revisá el mail: parece que le falta algo.' };

  var campos = ['zona', 'formacion', 'experiencia', 'pesados', 'usoIa'];
  for (var i = 0; i < campos.length; i++) {
    var c = campos[i];
    if (OPCIONES[c].indexOf(d[c]) < 0) return { error: 'Falta elegir una opción del formulario.' };
    p[c] = d[c];
  }

  p.herramientasIa = '';
  p.iaParaQue = '';
  if (p.usoIa !== 'No') {
    var elegidas = Array.isArray(d.herramientasIa) ? d.herramientasIa : [];
    elegidas = HERRAMIENTAS_IA.filter(function (h) { return elegidas.indexOf(h) >= 0; });
    if (!elegidas.length) return { error: 'Elegí qué herramientas de IA usás.' };
    if (elegidas.indexOf('Otra') >= 0) {
      var otra = limpiar_(d.iaOtra, 80);
      if (otra.length < 2) return { error: 'Escribí cuál es la otra herramienta de IA.' };
      elegidas[elegidas.indexOf('Otra')] = otra;
    }
    p.herramientasIa = elegidas.join(', ');
    p.iaParaQue = limpiar_(d.iaParaQue, 400);
    if (p.iaParaQue.length < 10) return { error: 'Contanos brevemente para qué usás la IA en tu trabajo.' };
  }

  p.linkedin = limpiar_(d.linkedin, 200);
  if (p.linkedin && !/^(https?:\/\/)?([a-z]{2,3}\.)?linkedin\.com\//i.test(p.linkedin)) {
    return { error: 'El link de LinkedIn no parece válido. Podés dejarlo vacío.' };
  }
  p.mensaje = limpiar_(d.mensaje, 600);

  if (d.acepta !== true) return { error: 'Falta aceptar el uso de tus datos para esta búsqueda.' };

  if (!d.cv || typeof d.cv !== 'string') return { error: 'Falta adjuntar tu CV en PDF.' };
  var bytes;
  try { bytes = Utilities.base64Decode(d.cv); } catch (err) { return { error: 'No pudimos leer el CV. Probá adjuntarlo de nuevo.' }; }
  if (bytes.length > MAX_CV_BYTES) return { error: 'El CV pesa más de 5 MB. Probá con una versión más liviana.' };
  // Un PDF siempre empieza con "%PDF"
  if (!(bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)) {
    return { error: 'El archivo no es un PDF. Guardá tu CV como PDF y adjuntalo de nuevo.' };
  }
  p.cvBytes = bytes;
  return p;
}

function repetida_(hoja, p) {
  var n = hoja.getLastRow();
  if (n < 2) return '';
  var valores = hoja.getRange(2, COL['PUESTO'], n - 1, 4).getValues(); // PUESTO, NOMBRE, CELULAR, EMAIL
  for (var i = valores.length - 1; i >= 0; i--) {
    if (valores[i][0] === PUESTOS[p.puesto] && (valores[i][3] === p.email || valores[i][2] === p.celularVisible)) {
      return 'Ya se había postulado (fila ' + (i + 2) + ')';
    }
  }
  return '';
}

/** Crea (una sola vez) la planilla y la carpeta de CVs. Se puede correr a mano desde el editor. */
function setup() {
  var cfg = asegurarSetup_();
  console.log('Planilla: https://docs.google.com/spreadsheets/d/' + cfg.sheetId);
  console.log('Carpeta: https://drive.google.com/drive/folders/' + cfg.folderId);
  return cfg;
}

function asegurarSetup_() {
  var props = PropertiesService.getScriptProperties();
  var sheetId = props.getProperty('SHEET_ID');
  var folderId = props.getProperty('FOLDER_ID');
  if (sheetId && folderId) return { sheetId: sheetId, folderId: folderId };

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    sheetId = props.getProperty('SHEET_ID');
    folderId = props.getProperty('FOLDER_ID');
    if (!folderId) {
      folderId = DriveApp.createFolder('Búsquedas INGECO').getId();
      props.setProperty('FOLDER_ID', folderId);
    }
    if (!sheetId) {
      var ss = SpreadsheetApp.create('Búsquedas INGECO — Postulaciones');
      formatearHoja_(ss.getSheets()[0].setName('Postulaciones'));
      DriveApp.getFileById(ss.getId()).moveTo(DriveApp.getFolderById(folderId));
      sheetId = ss.getId();
      props.setProperty('SHEET_ID', sheetId);
    }
  } finally {
    lock.releaseLock();
  }
  return { sheetId: sheetId, folderId: folderId };
}

function formatearHoja_(hoja) {
  if (hoja.getMaxColumns() < COLUMNAS.length) hoja.insertColumnsAfter(hoja.getMaxColumns(), COLUMNAS.length - hoja.getMaxColumns());
  hoja.getRange(1, 1, 1, hoja.getMaxColumns()).clearContent().clearFormat();
  hoja.getRange(1, 1, 1, COLUMNAS.length).setValues([COLUMNAS])
    .setFontWeight('bold').setFontColor('#ffffff').setBackground('#1e3a8a');
  hoja.setFrozenRows(1);
  hoja.getRange(2, 1, hoja.getMaxRows() - 1, hoja.getMaxColumns()).clearDataValidations();
  hoja.getRange(2, COL['FECHA'], hoja.getMaxRows() - 1, 1).setNumberFormat('dd/mm/yyyy hh:mm');
  hoja.getRange(2, COL['CELULAR'], hoja.getMaxRows() - 1, 1).setNumberFormat('@');
  var regla = SpreadsheetApp.newDataValidation().requireValueInList(ESTADOS, true).setAllowInvalid(false).build();
  hoja.getRange(2, COL['ESTADO'], hoja.getMaxRows() - 1, 1).setDataValidation(regla);
  ANCHOS.forEach(function (w, i) { hoja.setColumnWidth(i + 1, w); });
}

/**
 * Si los encabezados de la planilla no coinciden con COLUMNAS (porque cambió el formulario),
 * los reescribe y borra las filas de prueba del sistema. Solo cambia la estructura si la planilla
 * no tiene postulaciones reales; si las tiene, avisa en el registro y no toca nada.
 */
function alinearPlanilla_(hoja, cfg) {
  var ancho = Math.max(hoja.getLastColumn(), 1);
  var actuales = hoja.getRange(1, 1, 1, ancho).getValues()[0].filter(String);
  if (actuales.join('|') === COLUMNAS.join('|')) return;

  var colNombre = actuales.indexOf('NOMBRE Y APELLIDO') + 1;
  if (hoja.getLastRow() > 1 && colNombre > 0) {
    var nombres = hoja.getRange(2, colNombre, hoja.getLastRow() - 1, 1).getValues();
    for (var i = nombres.length - 1; i >= 0; i--) {
      if (nombres[i][0] === NOMBRE_PRUEBA) hoja.deleteRow(i + 2);
    }
    var archivos = DriveApp.searchFiles('title contains "' + NOMBRE_PRUEBA + '" and trashed = false');
    while (archivos.hasNext()) archivos.next().setTrashed(true);
  }
  if (hoja.getLastRow() > 1) {
    console.error('La planilla tiene postulaciones con columnas viejas; no se reacomoda sola.');
    throw new Error('columnas desalineadas');
  }
  formatearHoja_(hoja);
}

function carpetaPuesto_(folderId, nombre) {
  var raiz = DriveApp.getFolderById(folderId);
  var it = raiz.getFoldersByName(nombre);
  return it.hasNext() ? it.next() : raiz.createFolder(nombre);
}

function limpiar_(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

// Evita que un texto que empieza con = + - @ se interprete como fórmula en la planilla.
function seguro_(v) {
  return (typeof v === 'string' && /^[=+\-@]/.test(v)) ? "'" + v : v;
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
