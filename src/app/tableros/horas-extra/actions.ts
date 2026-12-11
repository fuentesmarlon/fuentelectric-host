'use server'

import { prisma } from '@/lib/prisma'
import { verificarAdmin } from '@/lib/auth'
import { formText, shiftDate, todayIsoDate } from '@/lib/form-validation'
import { bloquearFechasTurno } from '@/lib/bloqueos-turno'
import { revalidatePath } from 'next/cache'
import { format } from 'date-fns'
import { AccionSnapshot, Prisma } from '@prisma/client'
import { motivoAreaNoDisponible, motivoTrabajadorNoDisponible, motivoVehiculoNoDisponible } from '@/lib/reglas-turno'
import {
  TIPO_AUDITORIA_HORAS_EXTRA,
  formatearDuracion,
  leerDuracion,
  leerHora,
  textoHorarioHoraExtra,
  validarHoraExtra,
  validarVentanaHoraExtra,
} from '@/lib/horas-extra'

const MAX_MOTIVO = 500

function revalidarVistas() {
  revalidatePath('/tableros/horas-extra')
  revalidatePath('/tableros/programacion')
  revalidatePath('/tableros/historial')
}

const sumarDias = (fecha: Date, dias: number) => new Date(fecha.getTime() + dias * 86_400_000)
const textoFecha = (fecha: Date) => format(fecha, 'dd/MM/yyyy')

/** Texto de la columna "hora" del historial: "18:00 – 20:00 · 2 h" o solo "2 h". */
const horaAuditoria = (horaInicio: string | null, minutos: number) =>
  [textoHorarioHoraExtra(horaInicio, minutos), formatearDuracion(minutos)].filter(Boolean).join(' · ')

/**
 * Crear y editar comparten el flujo:
 * leer formulario → validar → (transacción con bloqueo por fecha) validar contra sus turnos
 * y otras horas extra → guardar + auditoría.
 */
async function guardarHoraExtra(modo: 'crear' | 'editar', formData: FormData): Promise<string | null> {
  const acceso = await verificarAdmin()
  if (!acceso.ok) return acceso.error
  const admin = acceso.user

  const id = formText(formData, 'id')
  const asignadoId = formText(formData, 'asignadoId')
  const fechaStr = formText(formData, 'fecha')
  const vehiculoId = formText(formData, 'vehiculoId')
  const areaId = formText(formData, 'areaId')
  const horaInicioRaw = formText(formData, 'horaInicio').trim()
  const motivo = formText(formData, 'motivo').trim().replace(/\s+/g, ' ')

  if (modo === 'editar' && !id) return 'Falta el identificador del registro.'
  if (!asignadoId || !fechaStr) return 'Elige el trabajador y la fecha.'

  const fecha = shiftDate(fechaStr)
  if (!fecha) return 'La fecha no es válida. Selecciónala del calendario.'

  const minutos = leerDuracion(formText(formData, 'horas'), formText(formData, 'minutos'))
  if (minutos === null) return 'La duración debe ser de 15 minutos a 12 horas, en bloques de 15 minutos.'

  const horaInicio = horaInicioRaw || null
  if (horaInicio !== null && leerHora(horaInicio) === null) return 'La hora de inicio no es válida (formato HH:MM).'

  if (motivo.length < 3) return 'Escribe el motivo de las horas extra (por ejemplo, el trabajo urgente que se atendió).'
  if (motivo.length > MAX_MOTIVO) return `El motivo puede tener como máximo ${MAX_MOTIVO} caracteres.`

  const hoyIso = todayIsoDate()
  const fueraDeVentana = validarVentanaHoraExtra(fechaStr, hoyIso)
  if (fueraDeVentana) return fueraDeVentana

  try {
    const [trabajador, vehiculo, area, actual] = await Promise.all([
      prisma.trabajador.findUnique({ where: { id: asignadoId } }),
      vehiculoId ? prisma.vehiculo.findUnique({ where: { id: vehiculoId } }) : Promise.resolve(null),
      areaId ? prisma.area.findUnique({ where: { id: areaId } }) : Promise.resolve(null),
      modo === 'editar' ? prisma.horaExtra.findUnique({ where: { id } }) : Promise.resolve(null),
    ])

    if (!trabajador) return 'El trabajador ya no existe. Actualiza la página.'
    if (vehiculoId && !vehiculo) return 'La unidad ya no existe. Actualiza la página.'
    if (areaId && !area) return 'El área ya no existe. Actualiza la página.'
    if (modo === 'editar') {
      if (!actual) return 'Este registro ya no existe (puede que lo hayan eliminado en otra pestaña).'
      const ventanaActual = validarVentanaHoraExtra(actual.fecha.toISOString().slice(0, 10), hoyIso)
      if (ventanaActual) return ventanaActual
    }

    // Para hoy o días futuros, la persona, la unidad y el área deben estar disponibles
    // (igual que al asignar un turno). Para días pasados se registra lo que ya ocurrió,
    // aunque hoy la persona esté, por ejemplo, de vacaciones.
    if (fechaStr >= hoyIso) {
      const motivoNoDisponible =
        motivoTrabajadorNoDisponible(trabajador) ??
        (vehiculo ? motivoVehiculoNoDisponible(vehiculo) : null) ??
        (area ? motivoAreaNoDisponible(area) : null)
      if (motivoNoDisponible) return motivoNoDisponible.replace('asignar un turno a', 'registrar horas extra a')
    }

    const error = await prisma.$transaction(async (tx) => {
      // Mismo bloqueo por fecha que los turnos: se valida y guarda sin que otro cambio
      // del mismo día se cuele en medio.
      await bloquearFechasTurno(tx, [sumarDias(fecha, -1), fecha, sumarDias(fecha, 1)])

      const [otras, turnos] = await Promise.all([
        tx.horaExtra.findMany({
          where: { asignadoId, fecha, ...(modo === 'editar' ? { NOT: { id } } : {}) },
          select: { minutos: true, horaInicio: true },
        }),
        tx.turnoDiario.findMany({
          where: { asignadoId, fecha: { in: [sumarDias(fecha, -1), fecha, sumarDias(fecha, 1)] } },
          select: { fecha: true, horario: true },
        }),
      ])

      const conflicto = validarHoraExtra({
        nombreTrabajador: trabajador.nombre,
        fecha: fechaStr,
        minutos,
        horaInicio,
        otrasDelDia: otras,
        turnosCercanos: turnos.map((t) => ({ fecha: t.fecha.toISOString().slice(0, 10), horario: t.horario })),
      })
      if (conflicto) return conflicto

      const datos = {
        asignadoId,
        asignadoNombre: trabajador.nombre,
        fecha,
        minutos,
        horaInicio,
        vehiculoId: vehiculo?.id ?? null,
        vehiculoCodigo: vehiculo?.codigo ?? null,
        areaId: area?.id ?? null,
        areaNombre: area?.nombre ?? null,
        motivo,
      }
      if (modo === 'crear') {
        await tx.horaExtra.create({ data: { ...datos, registradoPor: admin.nombre } })
      } else {
        await tx.horaExtra.update({ where: { id }, data: datos })
      }

      await tx.snapshotTurno.create({
        data: {
          nombreTrabajador: trabajador.nombre,
          areaTrabajo: area?.nombre ?? 'Sin área',
          vehiculoPlaca: vehiculo?.codigo ?? 'Sin unidad',
          tipoTurno: TIPO_AUDITORIA_HORAS_EXTRA,
          hora: horaAuditoria(horaInicio, minutos),
          esTurnoExtra: false,
          comentario: `[${modo === 'crear' ? 'Horas extra' : 'Edición · Horas extra'} del ${textoFecha(fecha)}] ${motivo}`,
          usuarioResponsable: admin.nombre,
          accion: modo === 'crear' ? AccionSnapshot.CREACION : AccionSnapshot.EDICION,
        },
      })
      return null
    })

    if (error) return error
    revalidarVistas()
    return null
  } catch (error: unknown) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
      return 'Este registro ya no existe.'
    }
    console.error(error)
    return 'Ocurrió un error inesperado al guardar las horas extra.'
  }
}

export async function crearHoraExtra(prevState: string | null, formData: FormData) {
  return guardarHoraExtra('crear', formData)
}

export async function actualizarHoraExtra(prevState: string | null, formData: FormData) {
  return guardarHoraExtra('editar', formData)
}

export async function eliminarHoraExtra(prevState: string | null, formData: FormData) {
  const acceso = await verificarAdmin()
  if (!acceso.ok) return acceso.error

  const id = formText(formData, 'id')
  if (!id) return 'Falta el identificador del registro.'

  try {
    const registro = await prisma.horaExtra.findUnique({ where: { id } })
    if (!registro) return 'Este registro ya fue eliminado.'

    const fueraDeVentana = validarVentanaHoraExtra(registro.fecha.toISOString().slice(0, 10), todayIsoDate())
    if (fueraDeVentana) return fueraDeVentana

    await prisma.$transaction(async (tx) => {
      await tx.horaExtra.delete({ where: { id } })
      await tx.snapshotTurno.create({
        data: {
          nombreTrabajador: registro.asignadoNombre,
          areaTrabajo: registro.areaNombre ?? 'Sin área',
          vehiculoPlaca: registro.vehiculoCodigo ?? 'Sin unidad',
          tipoTurno: TIPO_AUDITORIA_HORAS_EXTRA,
          hora: horaAuditoria(registro.horaInicio, registro.minutos),
          esTurnoExtra: false,
          comentario: `[Eliminado · Horas extra del ${textoFecha(registro.fecha)}] ${registro.motivo}`,
          usuarioResponsable: acceso.user.nombre,
          accion: AccionSnapshot.ELIMINACION,
        },
      })
    })
  } catch (error: unknown) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
      return 'Este registro ya fue eliminado.'
    }
    console.error(error)
    return 'Ocurrió un error al eliminar las horas extra.'
  }

  revalidarVistas()
  return null
}
