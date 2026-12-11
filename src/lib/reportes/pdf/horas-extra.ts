// PDF · detalle de horas extra sueltas (tabla HoraExtra). Solo aparece si hay registros.
import { jsPDF } from 'jspdf'
import autoTable, { type RowInput } from 'jspdf-autotable'
import { type DatosReporteExportacion } from '@/lib/reportes-exportacion'

import { PALETA, pdfSafe, obtenerFinalY } from './estilos'
import { dibujarTituloSeccion } from './portada'

export function renderizarHorasExtraPdf(
  doc: jsPDF,
  datos: DatosReporteExportacion,
  marginX: number,
  contentW: number,
  startY: number,
): number {
  if (datos.horasExtraDetalle.length === 0) return startY

  const cursorY = dibujarTituloSeccion(
    doc,
    '3. HORAS EXTRA SUELTAS',
    `${datos.kpis.registrosHorasExtra} registros  ·  ${datos.kpis.horasExtraSueltas} h en total  ·  no incluye los turnos extra completos de 12 h`,
    marginX,
    contentW,
    startY,
  )

  const body: RowInput[] = datos.horasExtraDetalle.map((h) => [
    h.fechaFormateada,
    pdfSafe(h.trabajador),
    pdfSafe(h.unidad),
    pdfSafe(h.area),
    pdfSafe(h.horario),
    h.duracion,
    pdfSafe(h.motivo),
    pdfSafe(h.registradoPor),
  ])
  body.push([
    { content: 'TOTAL', colSpan: 5, styles: { halign: 'right', fontStyle: 'bold', fillColor: PALETA.navyDark, textColor: PALETA.white } },
    { content: `${datos.kpis.horasExtraSueltas} h`, styles: { halign: 'center', fontStyle: 'bold', fillColor: PALETA.navyDark, textColor: PALETA.white } },
    { content: '', colSpan: 2, styles: { fillColor: PALETA.navyDark } },
  ])

  autoTable(doc, {
    startY: cursorY,
    head: [['Fecha', 'Trabajador', 'Unidad', 'Área', 'Horario', 'Duración', 'Motivo', 'Registrado por']],
    body,
    margin: { left: marginX, right: marginX, top: 42, bottom: 28 },
    styles: {
      font: 'helvetica',
      fontSize: 7.3,
      cellPadding: 3.2,
      lineColor: PALETA.cardBorder,
      lineWidth: 0.35,
      textColor: PALETA.textPrimary,
      valign: 'middle',
    },
    headStyles: { fillColor: PALETA.navyDark, textColor: PALETA.white, fontStyle: 'bold', fontSize: 7.3 },
    alternateRowStyles: { fillColor: PALETA.zebraBg },
    columnStyles: {
      0: { cellWidth: 56, halign: 'center' },
      1: { cellWidth: 130, fontStyle: 'bold' },
      2: { cellWidth: 52, halign: 'center' },
      3: { cellWidth: 96 },
      4: { cellWidth: 92, halign: 'center' },
      5: { cellWidth: 58, halign: 'center', fontStyle: 'bold', fillColor: PALETA.extraBg, textColor: PALETA.extraText },
      6: { cellWidth: 'auto' },
      7: { cellWidth: 84 },
    },
  })

  return obtenerFinalY(doc, cursorY + 30) + 16
}
