import { prisma } from '@/lib/prisma'
import { requerirAdminPagina } from '@/lib/sesion'
import { todayIsoDate } from '@/lib/form-validation'
import VehiculosClient from './VehiculosClient'

/** Date "solo día" de la base de datos -> "YYYY-MM-DD" ('' si no hay). */
const diaIso = (fecha: Date | null) => (fecha ? fecha.toISOString().slice(0, 10) : '')

export default async function VehiculosPage() {
  await requerirAdminPagina()

  // Cada vehículo con su ficha técnica (tabla FichaVehiculo, unida por vehiculoId).
  const vehiculos = await prisma.vehiculo.findMany({
    orderBy: { codigo: 'asc' },
    include: { ficha: true },
  })

  return (
    <VehiculosClient
      hoyIso={todayIsoDate()}
      vehiculos={vehiculos.map(({ ficha, ...vehiculo }) => ({
        ...vehiculo,
        ficha: ficha
          ? {
              ...ficha,
              vencimientoSeguro: diaIso(ficha.vencimientoSeguro),
              fechaAdquisicion: diaIso(ficha.fechaAdquisicion),
              actualizadoEn: ficha.actualizadoEn.toISOString(),
            }
          : null,
      }))}
    />
  )
}
