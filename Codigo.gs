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

// Valores permitidos: los mismos botones que muestra el formulario. Si llega otra cosa, se rechaza.
var OPCIONES = {
  zona: ['Gran San Miguel de Tucumán', 'Interior de Tucumán', 'Otra provincia'],
  formacion: ['Ingeniero/a industrial recibido/a', 'Estudiante avanzado/a de Ing. Industrial', 'Otra ingeniería', 'Otra formación'],
  experiencia: ['Sin experiencia', 'Menos de 2 años', '2 a 5 años', 'Más de 5 años'],
  pesados: ['Sí', 'No'],
  carnet: ['Sí', 'No']
};

var ESTADOS = ['Nueva', 'Revisada', 'Entrevista', 'Descartada', 'Contratada'];

var COLUMNAS = ['FECHA', 'PUESTO', 'NOMBRE Y APELLIDO', 'CELULAR', 'EMAIL', 'ZONA', 'FORMACIÓN',
  'EXPERIENCIA EN MANTENIMIENTO', 'EQUIPOS PESADOS', 'CARNET', 'LINKEDIN', 'MENSAJE', 'CV', 'ESTADO', 'NOTAS'];

var MAX_CV_BYTES = 5 * 1024 * 1024;
var TOPE_DIARIO = 300; // freno contra envíos automáticos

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
    return json_({ ok: false, error: 'Acción desconocida.' });
  } catch (err) {
    console.error(err && err.stack || err);
    return json_({ ok: false, error: 'Tuvimos un problema guardando tu postulación. Probá de nuevo en unos minutos.' });
  }
}

function postular_(d) {
  // Trampas para robots: un campo oculto que una persona nunca completa y un tiempo mínimo en la página.
  if (d.web) return { ok: true };
  if (Number(d.segundos) < 4) return { ok: true };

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
    var notas = repetida_(hoja, p);

    var carpeta = carpetaPuesto_(cfg.folderId, PUESTOS[p.puesto]);
    var fecha = new Date();
    var nombreArchivo = p.nombre + ' - CV - ' + Utilities.formatDate(fecha, 'America/Argentina/Buenos_Aires', 'yyyy-MM-dd HH.mm') + '.pdf';
    var archivo = carpeta.createFile(Utilities.newBlob(p.cvBytes, 'application/pdf', nombreArchivo));

    var fila = [fecha, PUESTOS[p.puesto], p.nombre, p.celularVisible, p.email, p.zona, p.formacion,
      p.experiencia, p.pesados, p.carnet, p.linkedin, p.mensaje, '', 'Nueva', notas].map(seguro_);
    hoja.appendRow(fila);
    var n = hoja.getLastRow();
    hoja.getRange(n, 13).setFormula('=HYPERLINK("' + archivo.getUrl() + '";"Ver CV")');
    hoja.getRange(n, 4).setNumberFormat('@').setValue(p.celularVisible);
  } finally {
    lock.releaseLock();
  }
  cache.put(claveDia, String(enviadosHoy + 1), 60 * 60 * 26);
  return { ok: true };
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

  var campos = ['zona', 'formacion', 'experiencia', 'pesados', 'carnet'];
  for (var i = 0; i < campos.length; i++) {
    var c = campos[i];
    if (OPCIONES[c].indexOf(d[c]) < 0) return { error: 'Falta elegir una opción del formulario.' };
    p[c] = d[c];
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
  var valores = hoja.getRange(2, 2, n - 1, 4).getValues(); // PUESTO, NOMBRE, CELULAR, EMAIL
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
      var hoja = ss.getSheets()[0].setName('Postulaciones');
      hoja.getRange(1, 1, 1, COLUMNAS.length).setValues([COLUMNAS])
        .setFontWeight('bold').setFontColor('#ffffff').setBackground('#1e3a8a');
      hoja.setFrozenRows(1);
      hoja.getRange('A2:A').setNumberFormat('dd/mm/yyyy hh:mm');
      hoja.getRange('D2:D').setNumberFormat('@');
      var regla = SpreadsheetApp.newDataValidation().requireValueInList(ESTADOS, true).setAllowInvalid(false).build();
      hoja.getRange('N2:N').setDataValidation(regla);
      [140, 230, 200, 150, 220, 180, 230, 170, 110, 80, 200, 320, 80, 110, 220]
        .forEach(function (w, i) { hoja.setColumnWidth(i + 1, w); });
      DriveApp.getFileById(ss.getId()).moveTo(DriveApp.getFolderById(folderId));
      sheetId = ss.getId();
      props.setProperty('SHEET_ID', sheetId);
    }
  } finally {
    lock.releaseLock();
  }
  return { sheetId: sheetId, folderId: folderId };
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
