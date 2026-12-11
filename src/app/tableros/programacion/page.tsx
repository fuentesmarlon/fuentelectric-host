import { prisma } from '@/lib/prisma'
import { requerirAdminPagina } from '@/lib/sesion'
import { rangoFechaTurno, todayIsoDate } from '@/lib/form-validation'
import { soloPersonalAsignable } from '@/lib/puestos-no-asignables'
import { obtenerEstadoVehiculoInfo } from '@/lib/estados-vehiculo'
import { calcularPeriodoProgramacion, diasDelRango } from '@/lib/programacion-turnos'
import ProgramacionClient, { type GrupoUnidad, type TurnoCelda } from './ProgramacionClient'

const DIAS_HISTORIAL_AREA = 120

type SearchParams = { desde?: string | string[]; hasta?: string | string[] }
const primero = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

export default async function ProgramacionPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  await requerirAdminPagina()

  const hoyIso = todayIsoDate()
  // Por defecto, la semana actual (lunes a domingo); con ?desde=&hasta= cualquier rango de hasta 31 días.
  const params = await searchParams
  const periodo = calcularPeriodoProgramacion({ desde: primero(params.desde), hasta: primero(params.hasta) }, hoyIso)
  const desdeHistorial = new Date(Date.parse(`${hoyIso}T12:00:00Z`) - DIAS_HISTORIAL_AREA * 86_400_000)

  const [vehiculos, trabajadoresActivos, areas, turnos, ultimasAreas, horasExtra] = await Promise.all([
    prisma.vehiculo.findMany({ orderBy: { codigo: 'asc' } }),
    prisma.trabajador.findMany({
      where: { disponibilidad: 'Activo' },
      orderBy: { nombre: 'asc' },
      select: { id: true, nombre: true, puesto: true, horarioEstablecido: true, vehiculoId: true },
    }),
    prisma.area.findMany({ where: { estado: 'Activo' }, orderBy: { nombre: 'asc' }, select: { id: true, nombre: true } }),
    prisma.turnoDiario.findMany({
      where: { fecha: { gte: rangoFechaTurno(periodo.desde).gte, lte: rangoFechaTurno(periodo.hasta).lte } },
      select: {
        id: true, asignadoId: true, asignadoNombre: true, vehiculoId: true, vehiculoCodigo: true,
        fecha: true, tipoTurno: true, horario: true, areaNombre: true, esTurnoExtra: true, esCupoExtra: true,
      },
    }),
    // Área sugerida para cada unidad: la de su turno más reciente
    prisma.turnoDiario.findMany({
      where: { fecha: { gte: desdeHistorial }, vehiculoId: { not: null }, areaId: { not: null } },
      orderBy: { fecha: 'desc' },
      distinct: ['vehiculoId'],
      select: { vehiculoId: true, areaId: true },
    }),
    // Horas extra sueltas del periodo: se marcan en la celda de esa persona y día
    prisma.horaExtra.groupBy({
      by: ['asignadoId', 'fecha'],
      where: { fecha: { gte: rangoFechaTurno(periodo.desde).gte, lte: rangoFechaTurno(periodo.hasta).lte }, asignadoId: { not: null } },
      _sum: { minutos: true },
    }),
  ])

  // Gerencia y personal administrativo nunca aparecen para asignar turnos
  const trabajadores = soloPersonalAsignable(trabajadoresActivos)
  const areasActivas = new Set(areas.map((a) => a.id))
  const areaSugerida = new Map(
    ultimasAreas.filter((u) => u.vehiculoId && u.areaId && areasActivas.has(u.areaId)).map((u) => [u.vehiculoId!, u.areaId!]),
  )

  const turnosCelda: TurnoCelda[] = turnos
    .filter((t) => t.asignadoId && t.vehiculoId)
    .map((t) => ({
      id: t.id,
      asignadoId: t.asignadoId!,
      asignadoNombre: t.asignadoNombre ?? 'Trabajador',
      vehiculoId: t.vehiculoId!,
      vehiculoCodigo: t.vehiculoCodigo ?? '',
      fecha: t.fecha.toISOString().slice(0, 10),
      tipoTurno: t.tipoTurno,
      horario: t.horario,
      areaNombre: t.areaNombre ?? '',
      esTurnoExtra: t.esTurnoExtra,
      esCupoExtra: t.esCupoExtra,
    }))

  // Una unidad aparece si está disponible, o si tiene personal fijo o turnos en el periodo
  // (estas últimas, bloqueadas para nuevos turnos si están en taller, vendidas, etc.).
  const grupos: GrupoUnidad[] = vehiculos
    .map((v) => {
      const info = obtenerEstadoVehiculoInfo(v.estado)
      const fijos = trabajadores.filter((t) => t.vehiculoId === v.id)
      return {
        vehiculoId: v.id,
        codigo: v.codigo,
        tipo: v.tipo,
        noPersonas: v.noPersonas,
        disponible: v.estado === 'DISPONIBLE',
        estadoLabel: info.label,
        areaSugeridaId: areaSugerida.get(v.id) ?? null,
        fijos: fijos.map((t) => ({ id: t.id, nombre: t.nombre, puesto: t.puesto, horarioEstablecido: t.horarioEstablecido })),
      }
    })
    .filter((g) => g.disponible || g.fijos.length > 0 || turnosCelda.some((t) => t.vehiculoId === g.vehiculoId))

  return (
    <ProgramacionClient
      key={periodo.clave}
      periodo={periodo}
      dias={diasDelRango(periodo.desde, periodo.hasta)}
      hoyIso={hoyIso}
      grupos={grupos}
      turnos={turnosCelda}
      areas={areas}
      trabajadores={trabajadores.map((t) => ({ id: t.id, nombre: t.nombre, puesto: t.puesto, horarioEstablecido: t.horarioEstablecido }))}
      sinUnidadFija={trabajadores.filter((t) => !t.vehiculoId).length}
      horasExtra={Object.fromEntries(horasExtra.map((h) => [`${h.asignadoId}|${h.fecha.toISOString().slice(0, 10)}`, h._sum.minutos ?? 0]))}
    />
  )
}
