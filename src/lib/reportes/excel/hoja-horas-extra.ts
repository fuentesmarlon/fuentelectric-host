// Excel · hoja de horas extra sueltas (tabla HoraExtra): una fila por registro.
import ExcelJS from 'exceljs'
import { type DatosReporteExportacion } from '@/lib/reportes-exportacion'

import { COLOR, THIN_BORDER, aplicarBannerCorporativo } from './estilos'

export function construirHojaHorasExtra(
  workbook: ExcelJS.Workbook,
  logoId: number | null,
  datos: DatosReporteExportacion,
) {
  const sheet = workbook.addWorksheet('Horas Extra', {
    pageSetup: {
      orientation: 'landscape',
      paperSize: 9,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
    },
  })

  aplicarBannerCorporativo(
    workbook,
    sheet,
    logoId,
    'HORAS EXTRA SUELTAS',
    `Registros: ${datos.kpis.registrosHorasExtra}   ·   Total: ${datos.kpis.horasExtraSueltas} h   ·   No incluye los turnos extra completos de 12 h (ver Turnos Extras y Consolidado)`,
    datos,
    10,
  )

  const widths = [14, 12, 28, 12, 22, 22, 12, 13, 44, 20]
  widths.forEach((w, i) => {
    sheet.getColumn(i + 1).width = w
  })

  sheet.getRow(5).height = 8
  const headIdx = 6
  const headers = ['Fecha', 'Día', 'Trabajador', 'Unidad', 'Área Operativa', 'Horario', 'Duración', 'Horas (dec.)', 'Motivo', 'Registrado por']
  const centradas = new Set([3, 6, 7])
  const hRow = sheet.getRow(headIdx)
  hRow.height = 24
  headers.forEach((h, i) => {
    const cell = hRow.getCell(i + 1)
    cell.value = h
    cell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: COLOR.white } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR.navyDark } }
    cell.alignment = { vertical: 'middle', horizontal: centradas.has(i) ? 'center' : 'left', indent: centradas.has(i) ? 0 : 1 }
    cell.border = { bottom: { style: 'medium', color: { argb: COLOR.goldAccent } } }
  })
  sheet.pageSetup.printTitlesRow = `${headIdx}:${headIdx}`

  if (datos.horasExtraDetalle.length === 0) {
    sheet.mergeCells(`A${headIdx + 1}:J${headIdx + 1}`)
    const vacio = sheet.getCell(`A${headIdx + 1}`)
    vacio.value = 'Sin horas extra sueltas registradas en este periodo.'
    vacio.font = { name: 'Calibri', size: 10, italic: true, color: { argb: COLOR.textMuted } }
    vacio.alignment = { vertical: 'middle', horizontal: 'center' }
    sheet.getRow(headIdx + 1).height = 26
    return
  }

  datos.horasExtraDetalle.forEach((h, idx) => {
    const r = sheet.getRow(headIdx + 1 + idx)
    r.height = 20
    const zebra = idx % 2 === 1 ? COLOR.zebraBg : COLOR.white
    const vals: ExcelJS.CellValue[] = [h.fechaFormateada, h.diaSemana, h.trabajador, h.unidad, h.area, h.horario, h.duracion, h.horas, h.motivo, h.registradoPor]
    vals.forEach((v, cIdx) => {
      const col = cIdx + 1
      const cell = r.getCell(col)
      cell.value = v
      cell.border = THIN_BORDER
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: zebra } }
      cell.font = { name: 'Calibri', size: 9.5, bold: col === 3 || col === 7, color: { argb: col === 2 || col === 10 ? COLOR.textMuted : COLOR.textPrimary } }
      cell.alignment = { vertical: 'middle', horizontal: centradas.has(cIdx) ? 'center' : 'left', indent: centradas.has(cIdx) ? 0 : 1, wrapText: col === 9 }
      if (col === 8) cell.numFmt = '0.##'
      if (col === 7) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR.extraBg } }
        cell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: COLOR.extraText } }
      }
    })
  })

  // Fila de total (con fórmula, para que siga cuadrando si se filtra o edita el archivo)
  const primera = headIdx + 1
  const ultima = headIdx + datos.horasExtraDetalle.length
  const rTot = sheet.getRow(ultima + 1)
  rTot.height = 22
  sheet.mergeCells(`A${ultima + 1}:G${ultima + 1}`)
  const etiqueta = sheet.getCell(`A${ultima + 1}`)
  etiqueta.value = 'TOTAL DE HORAS EXTRA SUELTAS'
  etiqueta.alignment = { vertical: 'middle', horizontal: 'right' }
  for (let c = 1; c <= 10; c++) {
    const cell = rTot.getCell(c)
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR.navyDark } }
    cell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: c === 8 ? COLOR.goldSoftText : COLOR.white } }
  }
  const total = rTot.getCell(8)
  total.value = { formula: `SUM(H${primera}:H${ultima})`, result: datos.kpis.horasExtraSueltas }
  total.numFmt = '0.##" h"'
  total.alignment = { vertical: 'middle', horizontal: 'center' }

  sheet.autoFilter = { from: `A${headIdx}`, to: `J${ultima}` }
}
