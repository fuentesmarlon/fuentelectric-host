// Horas extra sueltas (tabla HoraExtra): tiempo adicional a un turno, por ejemplo 2 horas
// por un trabajo urgente al salir. No reemplazan al "turno extra" completo de 12 h
// (TurnoDiario.esTurnoExtra), que sigue funcionando igual.
//
// Funciones puras (sin base de datos), usadas por las acciones de /tableros/horas-extra,
// la cuadrícula de Programación por unidad y los reportes.

import { RANGO_HORARIO, obtenerEtiquetaHorario } from '@/lib/horarios-turno'

/** Duración permitida de un registro: de 15 min a 12 h, de 15 en 15 minutos. */
export const MINUTOS_MINIMOS = 15
export const MINUTOS_MAXIMOS = 12 * 60
export const PASO_MINUTOS = 15
/** Tope de horas extra sueltas de una persona en un mismo día (sumando todos sus registros). */
export const MAX_MINUTOS_POR_DIA = 12 * 60
/** Se pueden registrar, editar o borrar horas extra de hasta 31 días atrás o 31 días adelante. */
export const DIAS_VENTANA_HORAS_EXTRA = 31

/** Valor que se usa en SnapshotTurno.tipoTurno para las horas extra (auditoría). */
export const TIPO_AUDITORIA_HORAS_EXTRA = 'HORAS_EXTRA'

const MIN_DIA = 24 * 60

/** "2 h", "1 h 30 min", "45 min". */
export function formatearDuracion(minutos: number): string {
  const h = Math.floor(minutos / 60)
  const m = minutos % 60
  if (h === 0) return `${m} min`
  return m === 0 ? `${h} h` : `${h} h ${m} min`
}

/** Horas en decimal para sumar en reportes (90 → 1.5). */
export const minutosAHoras = (minutos: number) => Math.round((minutos / 60) * 100) / 100

/** "HH:MM" → minutos desde la medianoche (o null si no es una hora válida). */
export function leerHora(valor: string | null | undefined): number | null {
  const m = valor?.match(/^([01]\d|2[0-3]):([0-5]\d)$/)
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}

const aHora = (minutosDelDia: number) => {
  const m = ((minutosDelDia % MIN_DIA) + MIN_DIA) % MIN_DIA
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

/** "18:00 – 20:30" (y "(día sig.)" si termina después de medianoche); '' si no hay hora de inicio. */
export function textoHorarioHoraExtra(horaInicio: string | null | undefined, minutos: number): string {
  const inicio = leerHora(horaInicio)
  if (inicio === null) return ''
  const fin = inicio + minutos
  return `${aHora(inicio)} – ${aHora(fin)}${fin > MIN_DIA ? ' (día sig.)' : ''}`
}

const sumarDiasIso = (iso: string, dias: number) =>
  new Date(Date.parse(`${iso}T12:00:00Z`) + dias * 86_400_000).toISOString().slice(0, 10)

/** null si la fecha está dentro de la ventana permitida; si no, el motivo. */
export function validarVentanaHoraExtra(fechaIso: string, hoyIso: string): string | null {
  const minimo = sumarDiasIso(hoyIso, -DIAS_VENTANA_HORAS_EXTRA)
  const maximo = sumarDiasIso(hoyIso, DIAS_VENTANA_HORAS_EXTRA)
  if (fechaIso < minimo) return `Solo se pueden registrar o modificar horas extra de los últimos ${DIAS_VENTANA_HORAS_EXTRA} días.`
  if (fechaIso > maximo) return `Solo se pueden programar horas extra con hasta ${DIAS_VENTANA_HORAS_EXTRA} días de anticipación.`
  return null
}

/** Duración en minutos a partir de los campos del formulario (horas + minutos); null si no es válida. */
export function leerDuracion(horasTexto: string, minutosTexto: string): number | null {
  if (!/^\d{1,2}$/.test(horasTexto.trim() || '0') || !/^\d{1,2}$/.test(minutosTexto.trim() || '0')) return null
  const total = Number(horasTexto || 0) * 60 + Number(minutosTexto || 0)
  if (total < MINUTOS_MINIMOS || total > MINUTOS_MAXIMOS || total % PASO_MINUTOS !== 0) return null
  return total
}

export type TurnoCercano = { fecha: string; horario: string }
export type HoraExtraDelDia = { minutos: number; horaInicio: string | null }

/**
 * Reglas al registrar horas extra de una persona en un día:
 *  1. Duración de 15 min a 12 h, de 15 en 15.
 *  2. Sumando sus otros registros de ese día, no más de 12 h de horas extra.
 *  3. Si se indica la hora de inicio, no se pueden cruzar con sus turnos (del día anterior,
 *     ese día o el siguiente: un turno nocturno termina al día siguiente) ni con otras
 *     horas extra suyas que también tengan hora de inicio.
 * `otrasDelDia` NO incluye el registro que se está editando.
 */
export function validarHoraExtra(datos: {
  nombreTrabajador: string
  fecha: string
  minutos: number
  horaInicio: string | null
  otrasDelDia: HoraExtraDelDia[]
  turnosCercanos: TurnoCercano[]
}): string | null {
  const { nombreTrabajador, fecha, minutos, horaInicio } = datos

  if (!Number.isInteger(minutos) || minutos < MINUTOS_MINIMOS || minutos > MINUTOS_MAXIMOS || minutos % PASO_MINUTOS !== 0) {
    return 'La duración debe ser de 15 minutos a 12 horas, en bloques de 15 minutos.'
  }

  const yaRegistrados = datos.otrasDelDia.reduce((s, h) => s + h.minutos, 0)
  if (yaRegistrados + minutos > MAX_MINUTOS_POR_DIA) {
    return `${nombreTrabajador} ya tiene ${formatearDuracion(yaRegistrados)} de horas extra ese día; con estas pasaría de ${formatearDuracion(MAX_MINUTOS_POR_DIA)}.`
  }

  if (horaInicio === null) return null
  const inicio = leerHora(horaInicio)
  if (inicio === null) return 'La hora de inicio no es válida (formato HH:MM).'
  const fin = inicio + minutos
  const texto = textoHorarioHoraExtra(horaInicio, minutos)

  for (const turno of datos.turnosCercanos) {
    const rango = RANGO_HORARIO[turno.horario]
    if (!rango) continue
    const desfase = turno.fecha === fecha ? 0 : turno.fecha === sumarDiasIso(fecha, -1) ? -MIN_DIA : turno.fecha === sumarDiasIso(fecha, 1) ? MIN_DIA : null
    if (desfase === null) continue
    const tIni = rango.inicio * 60 + desfase
    const tFin = rango.fin * 60 + desfase
    if (inicio < tFin && tIni < fin) {
      const dia = turno.fecha === fecha ? 'de ese día' : turno.fecha < fecha ? 'del día anterior' : 'del día siguiente'
      return `Las horas extra (${texto}) se cruzan con el turno ${dia} de ${nombreTrabajador} (${obtenerEtiquetaHorario(turno.horario)}). Deben empezar cuando termina el turno o terminar antes de que empiece.`
    }
  }

  for (const otra of datos.otrasDelDia) {
    const oIni = leerHora(otra.horaInicio)
    if (oIni === null) continue
    if (inicio < oIni + otra.minutos && oIni < fin) {
      return `Las horas extra (${texto}) se cruzan con otras horas extra de ${nombreTrabajador} ese día (${textoHorarioHoraExtra(otra.horaInicio, otra.minutos)}).`
    }
  }

  return null
}
