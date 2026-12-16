'use server'

import { prisma } from '@/lib/prisma'
import { verificarAdmin } from '@/lib/auth'
import { shiftDate, todayIsoDate } from '@/lib/form-validation'
import { bloquearFechasTurno } from '@/lib/bloqueos-turno'
import { revalidatePath } from 'next/cache'
import { format } from 'date-fns'
import { AccionSnapshot, EstadoDia, HorarioBase, Prisma } from '@prisma/client'
import {
  MAX_CAMBIOS_PROGRAMACION,
  planificarProgramacion,
  type ErrorProgramacion,
  type TurnoNuevoProgramacion,
} from '@/lib/programacion-turnos'

export type ResultadoProgramacion =
  | { ok: true; creados: number; eliminados: number; mensaje: string }
  | { ok: false; mensaje: string; errores: ErrorProgramacion[] }

const fallo = (mensaje: string, errores: ErrorProgramacion[] = []): ResultadoProgramacion => ({ ok: false, mensaje, errores })

const esTexto = (v: unknown, max = 64): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
const HORARIOS = new Set<string>(Object.values(HorarioBase))

/** Revisa la forma de lo que manda el navegador (nunca se confía en ella). */
function leerEntrada(entrada: unknown): { crear: TurnoNuevoProgramacion[]; eliminarIds: string[]; permitirCupoExtra: boolean } | null {
  if (!entrada || typeof entrada !== 'object') return null
  const { crear, eliminarIds, permitirCupoExtra } = entrada as Record<string, unknown>
  if (!Array.isArray(crear) || !Array.isArray(eliminarIds)) return null
  if (crear.length + eliminarIds.length > MAX_CAMBIOS_PROGRAMACION) return null

  const nuevos: TurnoNuevoProgramacion[] = []
  for (const item of crear) {
    if (!item || typeof item !== 'object') return null
    const { asignadoId, vehiculoId, fecha, horario, areaId, esTurnoExtra } = item as Record<string, unknown>
    if (!esTexto(asignadoId) || !esTexto(vehiculoId) || !esTexto(areaId) || !esTexto(fecha, 10) || !esTexto(horario)) return null
    if (!shiftDate(fecha) || !HORARIOS.has(horario)) return null
    if (esTurnoExtra !== undefined && typeof esTurnoExtra !== 'boolean') return null
    nuevos.push({ asignadoId, vehiculoId, fecha, horario, areaId, esTurnoExtra: esTurnoExtra === true })
  }
  if (!eliminarIds.every((id) => esTexto(id))) return null

  return { crear: nuevos, eliminarIds: eliminarIds as string[], permitirCupoExtra: permitirCupoExtra === true }
}

/**
 * Guarda los cambios de la cuadrícula de Programación por unidad.
 * Todo o nada: si un solo turno no cumple las reglas, no se guarda ninguno y se devuelve
 * la lista de celdas con su motivo para marcarlas en pantalla.
 */
export async function guardarProgramacion(entrada: unknown): Promise<ResultadoProgramacion> {
  const acceso = await verificarAdmin()
  if (!acceso.ok) return fallo(acceso.error)
  const admin = acceso.user

  const datos = leerEntrada(entrada)
  if (!datos) return fallo('Los cambios enviados no son válidos. Actualiza la página e inténtalo de nuevo.')
  if (datos.crear.length === 0 && datos.eliminarIds.length === 0) return fallo('No hay cambios para guardar.')

  try {
    const asignadosIds = [...new Set(datos.crear.map((c) => c.asignadoId))]
    const vehiculosIds = [...new Set(datos.crear.map((c) => c.vehiculoId))]
    const areasIds = [...new Set(datos.crear.map((c) => c.areaId))]

    const [trabajadores, vehiculos, areas, aEliminar] = await Promise.all([
      prisma.trabajador.findMany({ where: { id: { in: asignadosIds } }, select: { id: true, nombre: true, disponibilidad: true, puesto: true } }),
      prisma.vehiculo.findMany({ where: { id: { in: vehiculosIds } }, select: { id: true, codigo: true, estado: true, noPersonas: true } }),
      prisma.area.findMany({ where: { id: { in: areasIds } }, select: { id: true, nombre: true, estado: true } }),
      prisma.turnoDiario.findMany({ where: { id: { in: datos.eliminarIds } }, select: { fecha: true } }),
    ])

    const fechasIso = [...new Set([...datos.crear.map((c) => c.fecha), ...aEliminar.map((t) => t.fecha.toISOString().slice(0, 10))])]
    const fechas = fechasIso.map((f) => shiftDate(f)!)

    const resultado = await prisma.$transaction(
      async (tx) => {
        // Mismo bloqueo por fecha que crear/editar y la carga masiva: nadie más puede
        // asignar en esas fechas mientras se valida y se guarda esta programación.
        await bloquearFechasTurno(tx, fechas)

        const existentes = await tx.turnoDiario.findMany({
          where: {
            OR: [
              { id: { in: datos.eliminarIds } },
              { fecha: { in: fechas }, OR: [{ vehiculoId: { in: vehiculosIds } }, { asignadoId: { in: asignadosIds } }] },
            ],
          },
          select: {
            id: true, asignadoId: true, asignadoNombre: true, vehiculoId: true, vehiculoCodigo: true,
            fecha: true, tipoTurno: true, horario: true, esTurnoExtra: true, areaNombre: true, comentario: true,
          },
        })

        const plan = planificarProgramacion({
          crear: datos.crear,
          eliminarIds: datos.eliminarIds,
          existentes: existentes.map((t) => ({ ...t, fecha: t.fecha.toISOString().slice(0, 10) })),
          trabajadores: new Map(trabajadores.map((t) => [t.id, t])),
          vehiculos: new Map(vehiculos.map((v) => [v.id, v])),
          areas: new Map(areas.map((a) => [a.id, a])),
          permitirCupoExtra: datos.permitirCupoExtra,
          hoyIso: todayIsoDate(),
        })
        if (plan.errores.length > 0) return { ok: false as const, errores: plan.errores }

        if (plan.eliminar.length > 0) {
          await tx.turnoDiario.deleteMany({ where: { id: { in: plan.eliminar.map((t) => t.id) } } })
        }
        if (plan.crear.length > 0) {
          await tx.turnoDiario.createMany({
            data: plan.crear.map((c) => ({
              asignadoId: c.asignadoId,
              asignadoNombre: c.asignadoNombre,
              registradoPor: admin.nombre,
              fecha: shiftDate(c.fecha)!,
              estado: EstadoDia.TRABAJO_12,
              tipoTurno: c.tipoTurno,
              horario: c.horario as HorarioBase,
              areaId: c.areaId,
              areaNombre: c.areaNombre,
              vehiculoId: c.vehiculoId,
              vehiculoCodigo: c.vehiculoCodigo,
              esTurnoExtra: c.esTurnoExtra,
              esCupoExtra: c.esCupoExtra,
            })),
          })
        }

        // Auditoría: una fila por turno creado o eliminado, igual que el resto del sistema
        const textoFecha = (iso: string) => format(shiftDate(iso)!, 'dd/MM/yyyy')
        await tx.snapshotTurno.createMany({
          data: [
            ...plan.crear.map((c) => ({
              nombreTrabajador: c.asignadoNombre,
              areaTrabajo: c.areaNombre,
              vehiculoPlaca: c.vehiculoCodigo,
              tipoTurno: c.tipoTurno,
              hora: c.horario,
              esTurnoExtra: c.esTurnoExtra,
              comentario: `[Programación por unidad · ${textoFecha(c.fecha)}]${c.esTurnoExtra ? ' Turno extra' : ''}${c.esCupoExtra ? ' Cupo extra' : ''}`,
              usuarioResponsable: admin.nombre,
              accion: AccionSnapshot.CREACION,
            })),
            ...plan.eliminar.map((t) => ({
              nombreTrabajador: t.asignadoNombre ?? 'Trabajador no disponible',
              areaTrabajo: t.areaNombre ?? 'Área no disponible',
              vehiculoPlaca: t.vehiculoCodigo ?? 'Vehículo no disponible',
              tipoTurno: t.tipoTurno,
              hora: t.horario,
              esTurnoExtra: t.esTurnoExtra,
              comentario: `[Programación por unidad · Eliminado · Turno del ${textoFecha(t.fecha)}]${t.comentario ? ` ${t.comentario}` : ''}`,
              usuarioResponsable: admin.nombre,
              accion: AccionSnapshot.ELIMINACION,
            })),
          ],
        })

        return { ok: true as const, creados: plan.crear.length, extras: plan.crear.filter((c) => c.esTurnoExtra).length, eliminados: plan.eliminar.length }
      },
      { maxWait: 10_000, timeout: 120_000 },
    )

    if (!resultado.ok) {
      const n = resultado.errores.length
      return fallo(`No se guardó nada: ${n} ${n === 1 ? 'celda no cumple' : 'celdas no cumplen'} las reglas. Corrige las marcadas en rojo e inténtalo de nuevo.`, resultado.errores)
    }

    revalidatePath('/tableros')
    revalidatePath('/tableros/asistencias')
    revalidatePath('/tableros/historial')
    revalidatePath('/tableros/programacion')

    const partes = [
      resultado.creados > 0 &&
        `${resultado.creados} ${resultado.creados === 1 ? 'turno creado' : 'turnos creados'}${resultado.extras > 0 ? ` (${resultado.extras} ${resultado.extras === 1 ? 'turno extra' : 'turnos extra'})` : ''}`,
      resultado.eliminados > 0 && `${resultado.eliminados} ${resultado.eliminados === 1 ? 'turno eliminado' : 'turnos eliminados'}`,
    ].filter(Boolean)
    return { ok: true, creados: resultado.creados, eliminados: resultado.eliminados, mensaje: `Programación guardada: ${partes.join(' y ') || 'sin cambios'}.` }
  } catch (error: unknown) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return fallo('Alguien registró un turno en esas fechas al mismo tiempo. Actualiza la página y vuelve a intentarlo.')
    }
    console.error(error)
    return fallo('Ocurrió un error inesperado al guardar la programación. No se guardó ningún cambio.')
  }
}
