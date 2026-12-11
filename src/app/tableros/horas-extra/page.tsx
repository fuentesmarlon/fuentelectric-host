import { prisma } from '@/lib/prisma'
import { requerirAdminPagina } from '@/lib/sesion'
import { rangoFechaTurno, todayIsoDate } from '@/lib/form-validation'
import { soloPersonalAsignable } from '@/lib/puestos-no-asignables'
import { calcularPeriodoProgramacion, diasDelRango } from '@/lib/programacion-turnos'
import HorasExtraClient, { type HoraExtraFila } from './HorasExtraClient'

type SearchParams = { desde?: string | string[]; hasta?: string | string[] }
const primero = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

export default async function HorasExtraPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  await requerirAdminPagina()

  const hoyIso = todayIsoDate()
  const params = await searchParams
  const periodo = calcularPeriodoProgramacion({ desde: primero(params.desde), hasta: primero(params.hasta) }, hoyIso)
  const rango = { gte: rangoFechaTurno(periodo.desde).gte, lte: rangoFechaTurno(periodo.hasta).lte }

  const [registros, trabajadoresActivos, vehiculos, areas, turnos] = await Promise.all([
    prisma.horaExtra.findMany({
      where: { fecha: rango },
      orderBy: [{ fecha: 'desc' }, { creadoEn: 'desc' }],
    }),
    prisma.trabajador.findMany({
      where: { disponibilidad: 'Activo' },
      orderBy: { nombre: 'asc' },
      select: { id: true, nombre: true, puesto: true, vehiculoId: true },
    }),
    prisma.vehiculo.findMany({ orderBy: { codigo: 'asc' }, select: { id: true, codigo: true, estado: true } }),
    prisma.area.findMany({ orderBy: { nombre: 'asc' }, select: { id: true, nombre: true, estado: true } }),
    // Turnos del periodo: para mostrar el turno de ese día y proponer unidad, área y hora de inicio
    prisma.turnoDiario.findMany({
      where: { fecha: rango, asignadoId: { not: null } },
      select: { asignadoId: true, fecha: true, horario: true, vehiculoId: true, vehiculoCodigo: true, areaId: true },
    }),
  ])

  const filas: HoraExtraFila[] = registros.map((r) => ({
    id: r.id,
    asignadoId: r.asignadoId,
    asignadoNombre: r.asignadoNombre,
    fecha: r.fecha.toISOString().slice(0, 10),
    minutos: r.minutos,
    horaInicio: r.horaInicio,
    vehiculoId: r.vehiculoId,
    vehiculoCodigo: r.vehiculoCodigo,
    areaId: r.areaId,
    areaNombre: r.areaNombre,
    motivo: r.motivo,
    registradoPor: r.registradoPor,
  }))

  return (
    <HorasExtraClient
      key={periodo.clave}
      periodo={periodo}
      totalDias={diasDelRango(periodo.desde, periodo.hasta).length}
      hoyIso={hoyIso}
      registros={filas}
      trabajadores={soloPersonalAsignable(trabajadoresActivos)}
      vehiculos={vehiculos}
      areas={areas}
      turnos={turnos.map((t) => ({
        asignadoId: t.asignadoId!,
        fecha: t.fecha.toISOString().slice(0, 10),
        horario: t.horario,
        vehiculoId: t.vehiculoId,
        vehiculoCodigo: t.vehiculoCodigo,
        areaId: t.areaId,
      }))}
    />
  )
}
