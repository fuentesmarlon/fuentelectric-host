import { requerirSesion } from '@/lib/sesion'
import { cookies } from 'next/headers'
import { Inter } from 'next/font/google'
import { COOKIE_TEMA, leerTema } from '@/lib/tema'
import { DashboardShell } from '@/components/dashboard/shell'
import './dashboard.css'

const inter = Inter({ subsets: ['latin'], variable: '--font-dashboard-inter', display: 'swap' })

export default async function TableroLayout({ children }: { children: React.ReactNode }) {
  // Sesión compartida (cacheada) con la página; incluye el control de caducidad
  const sesion = await requerirSesion()
  const tema = leerTema((await cookies()).get(COOKIE_TEMA)?.value)

  return (
    <DashboardShell
      role={sesion.rol}
      name={sesion.nombre}
      email={sesion.email}
      fontClass={inter.variable}
      tema={tema}
    >
      {children}
    </DashboardShell>
  )
}
