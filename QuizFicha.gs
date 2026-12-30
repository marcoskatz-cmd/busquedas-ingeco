/**
 * Pestaña FICHA: el resultado de un postulante, explicado. Se elige el nombre en el desplegable y todo se completa solo
 * con fórmulas sobre QUIZ PERFILES (no hay que correr nada cuando alguien rinde).
 *
 * quizFicha_ la arma de cero: correrla de nuevo solo si cambian las preguntas. No toca ninguna otra pestaña.
 */
var FICHA_HOJA = 'FICHA';
var FICHA_ELIGIO = '✓ Eligió';
var FICHA_PERFILES = {
  P: { fondo: '#dbe5fb', fuerte: '#1e3a8a', que: 'Anticipa, ordena, arma procedimientos y calendarios. Prefiere que no haya urgencias.' },
  E: { fondo: '#ffe6b3', fuerte: '#8a5a00', que: 'Va al lugar, actúa rápido, resuelve con lo que tiene a mano.' },
  A: { fondo: '#e6dcf7', fuerte: '#5b3a9e', que: 'Mide antes de decidir, busca la causa en los datos, piensa en costo total.' },
  C: { fondo: '#d3efeb', fuerte: '#0e6f63', que: 'Trabaja con la gente, negocia, alinea taller, obras y proveedores.' }
};

/** Desde el editor de Apps Script: arma de nuevo la pestaña FICHA. */
function armarFicha() { quizFicha_(); }

function quizFicha_() {
  var datos = quizHoja_(), ss = datos.getParent();
  var vieja = ss.getSheetByName(FICHA_HOJA);
  var elegido = vieja ? vieja.getRange('B2').getValue() : '';
  if (vieja) ss.deleteSheet(vieja);
  var h = ss.insertSheet(FICHA_HOJA, datos.getIndex() - 1);

  var Q = PERFILES_QUIZ, filas = [], marcas = { titulo: [], preg: [], ops: [], dev: [] };
  // Dato del postulante elegido (la fila sale de D2, oculta). Punto y coma: vale en cualquier configuración regional.
  function dato(col) {
    var letra = String.fromCharCode(64 + QC[col]);
    return "INDEX('" + QUIZ_HOJA + "'!" + letra + ':' + letra + ';$D$2)';
  }
  function extraer(patron) { return 'IFERROR(REGEXEXTRACT(' + dato('DETALLE') + ';"(?m)^' + patron + '");"")'; }
  function fila(a, b, c, d) { filas.push([a, b || '', c || '', d || '']); return filas.length; }
  function titulo(t) { marcas.titulo.push(fila(t)); }

  fila('Ficha del postulante');
  fila('Elegí a quién ver', '', '', "=IFERROR(MATCH($B$2;'" + QUIZ_HOJA + "'!A:A;0);\"\")");
  titulo('Resultado');
  var rPerfil = fila('Perfil', '=IFERROR(IF(' + dato('PERFIL') + '="";"Todavía no hay resultado";' + dato('PERFIL') + ');"Elegí un nombre arriba")');
  fila('Estado', '=IFERROR(' + dato('ESTADO') + '&IF(' + dato('EMPEZÓ') + '="";"";" · empezó el "&TEXT(' + dato('EMPEZÓ') + ';"dd/mm hh:mm")&" · "&ROUND(' + dato('MINUTOS') + ')&" minutos");"")');
  fila('Sin responder', '=IFERROR(IF(' + dato('SIN RESPONDER') + '="";"";' + dato('SIN RESPONDER') + '&" de ' + Q.mc.length + '");"")');
  fila('Salió de la página', '=IFERROR(' + dato('SALIDAS DE LA PÁGINA') + '&"";"")');
  fila('Pegado o saltos', '=IFERROR(' + dato('PEGADO / SALTOS') + '&"";"")');

  titulo('Cómo se reparten sus ' + Q.mc.length + ' respuestas');
  var rBarras = filas.length + 1;
  Object.keys(FICHA_PERFILES).forEach(function (k) {
    var n = 'N(' + dato(QUIZ_PERFIL[k].toUpperCase()) + ')';
    fila(QUIZ_PERFIL[k], '=IFERROR(REPT("█";2*' + n + ');"")&CHAR(10)&"' + FICHA_PERFILES[k].que + '"', '=IFERROR(' + n + '&" de ' + Q.mc.length + '";"")');
  });
  var rNota = fila('Cómo leerlo', 'No hay respuestas correctas ni incorrectas. El perfil no descarta a nadie: sirve para elegir qué repreguntar en la entrevista ("En esta pregunta elegiste esta opción, ¿por qué?").');

  titulo('Parte 1 · Qué haría en cada situación');
  var rParte1 = filas.length + 1;
  Q.mc.forEach(function (q, i) {
    var r = fila((i + 1) + '. ' + q.tema, q.texto, '', '=' + extraer(q.id + ' .*? · (Planificador|Ejecutor|Analista|Coordinador) · '));
    filas[r - 1][2] = '=IF($D' + r + '<>"";' + extraer(q.id + ' .*? · (\\d+) s · ') + '&" s de ' + q.seg + '";' +
      'IF(' + extraer('(' + q.id + ') ') + '="";"";"Se le acabó el tiempo"))';
    marcas.preg.push(r);
    q.opciones.forEach(function (o) {
      marcas.ops.push(fila(QUIZ_PERFIL[o[0]], o[1], '=IF($D$' + r + '="' + QUIZ_PERFIL[o[0]] + '";"' + FICHA_ELIGIO + '";"")'));
    });
  });
  var rFinParte1 = filas.length;

  titulo('Parte 2 · Con sus palabras');
  Q.dev.forEach(function (q) {
    var largo = 'LEN(' + dato(q.id) + ')';
    marcas.preg.push(fila(q.id + '. ' + q.tema, q.texto, '=IFERROR(IF(' + largo + '=0;"";' + largo + '&" de ' + q.max + ' letras · "&' + extraer(q.id + ' .* caracteres · (\\d+:\\d+) min') + '&" min");"")'));
    marcas.dev.push(fila('Su respuesta', '=IFERROR(IF(' + dato(q.id) + '="";"(sin respuesta)";' + dato(q.id) + ');"")'));
  });

  var total = filas.length;
  if (h.getMaxRows() > total) h.deleteRows(total + 1, h.getMaxRows() - total);
  if (h.getMaxColumns() > 4) h.deleteColumns(5, h.getMaxColumns() - 4);
  h.setColumnWidth(1, 165).setColumnWidth(2, 560).setColumnWidth(3, 150);
  h.setHiddenGridlines(true);
  var todo = h.getRange(1, 1, total, 4);
  todo.setValues(filas).setFontFamily('Arial').setFontSize(11).setFontColor('#171c2e').setVerticalAlignment('middle')
    .setWrapStrategy(SpreadsheetApp.WrapStrategy.WRAP);
  h.getRange(1, 1, total, 1).setFontWeight('bold').setFontColor('#5b6275');
  h.getRange(1, 3, total, 1).setHorizontalAlignment('center').setFontColor('#5b6275');

  h.getRange('A1:D1').setBackground('#1e3a8a').setWrapStrategy(SpreadsheetApp.WrapStrategy.OVERFLOW);
  h.getRange('A1').setFontSize(16).setFontColor('#ffffff');
  h.getRange('A2:D2').setBackground('#e6ecfb');
  h.getRange('B2').setFontSize(14).setFontWeight('bold').setBackground('#ffffff')
    .setBorder(true, true, true, true, false, false, '#1e3a8a', SpreadsheetApp.BorderStyle.SOLID_MEDIUM)
    .setDataValidation(SpreadsheetApp.newDataValidation().requireValueInRange(datos.getRange('A2:A'), true).setAllowInvalid(false).build());
  h.setRowHeight(1, 40).setRowHeight(2, 44);
  h.setFrozenRows(2);

  marcas.titulo.forEach(function (r) {
    h.getRange(r, 1, 1, 4).setBackground('#2b4fb3').setWrapStrategy(SpreadsheetApp.WrapStrategy.OVERFLOW);
    h.getRange(r, 1).setFontSize(13).setFontColor('#ffffff');
  });
  h.getRange(rPerfil, 2).setFontSize(16).setFontWeight('bold').setFontColor('#1e3a8a');
  Object.keys(FICHA_PERFILES).forEach(function (k, i) {
    h.getRange(rBarras + i, 1, 1, 3).setFontColor(FICHA_PERFILES[k].fuerte).setBackground(FICHA_PERFILES[k].fondo);
    h.getRange(rBarras + i, 3).setFontSize(14).setFontWeight('bold');
  });
  h.getRange(rNota, 2).setFontStyle('italic');
  marcas.preg.forEach(function (r) {
    h.getRange(r, 1, 1, 3).setBackground('#eceff6').setBorder(true, null, null, null, false, false, '#8f98b3', SpreadsheetApp.BorderStyle.SOLID);
    h.getRange(r, 1, 1, 2).setFontColor('#171c2e').setFontWeight('bold');
  });
  marcas.ops.forEach(function (r) {
    h.getRange(r, 1, 1, 3).setFontColor('#7a8093').setFontWeight('normal');
  });
  marcas.dev.forEach(function (r) { h.getRange(r, 1, 1, 3).setVerticalAlignment('top'); h.getRange(r, 2).setFontSize(12); });

  // La opción elegida se pinta con el color de su perfil; además dice "✓ Eligió", para no depender del color.
  var zona = h.getRange(rParte1, 1, rFinParte1 - rParte1 + 1, 3);
  h.setConditionalFormatRules(Object.keys(FICHA_PERFILES).map(function (k) {
    return SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=($C' + rParte1 + '&$A' + rParte1 + ')="' + FICHA_ELIGIO + QUIZ_PERFIL[k] + '"')
      .setBackground(FICHA_PERFILES[k].fondo).setFontColor(FICHA_PERFILES[k].fuerte).setBold(true).setRanges([zona]).build();
  }));
  h.hideColumns(4);

  h.getRange('B2').setValue(elegido || (datos.getLastRow() > 1 ? datos.getRange(datos.getLastRow(), 1).getValue() : ''));
  return { ok: true, filas: total, gid: h.getSheetId() };
}
