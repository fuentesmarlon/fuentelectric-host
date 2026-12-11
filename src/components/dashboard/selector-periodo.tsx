'use client'

import { useState, type FormEvent, type MouseEvent, type ReactNode } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { MAX_DIAS_PROGRAMACION, sumarDias, type PeriodoProgramacion } from '@/lib/programacion-turnos'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { CalendarRange, ChevronLeft, ChevronRight } from 'lucide-react'

type Rango = { desde: string; hasta: string }
const hrefRango = (r: Rango) => `?desde=${r.desde}&hasta=${r.hasta}`

/**
 * Selector de periodo compartido (Programación por unidad y Horas extra):
 * flechas (mismo número de días antes/después), atajos de semana, quincena y mes, y un
 * rango libre con calendario de hasta MAX_DIAS_PROGRAMACION días. El periodo viaja en la
 * dirección (?desde=&hasta=), así se puede recargar o compartir.
 * `hayCambios`: si hay algo sin guardar, pide confirmación antes de cambiar de fechas.
 * `children`: lo que va a la derecha del calendario (por ejemplo, un buscador).
 */
export function SelectorPeriodo({ periodo, totalDias, hayCambios = false, idBase, children }: {
  periodo: PeriodoProgramacion
  totalDias: number
  hayCambios?: boolean
  idBase: string
  children?: ReactNode
}) {
  const router = useRouter()
  const [desdeElegido, setDesdeElegido] = useState(periodo.desde)
  const [hastaElegido, setHastaElegido] = useState(periodo.hasta)

  const confirmarSalida = (e: MouseEvent) => {
    if (hayCambios && !window.confirm('Tienes cambios sin guardar. ¿Cambiar de fechas sin guardarlos?')) e.preventDefault()
  }
  const esActual = (r: Rango) => r.desde === periodo.desde && r.hasta === periodo.hasta

  const maximoHasta = desdeElegido ? sumarDias(desdeElegido, MAX_DIAS_PROGRAMACION - 1) : undefined
  const errorRango = !desdeElegido || !hastaElegido
    ? 'Elige las dos fechas.'
    : hastaElegido < desdeElegido
      ? 'La fecha «Hasta» debe ser igual o posterior a «Desde».'
      : maximoHasta && hastaElegido > maximoHasta
        ? `Puedes ver como máximo ${MAX_DIAS_PROGRAMACION} días a la vez.`
        : null

  const verRango = (e: FormEvent) => {
    e.preventDefault()
    if (errorRango) return
    if (hayCambios && !window.confirm('Tienes cambios sin guardar. ¿Cambiar de fechas sin guardarlos?')) return
    router.push(hrefRango({ desde: desdeElegido, hasta: hastaElegido }))
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline" size="icon" aria-label="Periodo anterior" title="Mismo número de días, antes">
            <Link href={hrefRango(periodo.anterior)} onClick={confirmarSalida}><ChevronLeft className="size-4" /></Link>
          </Button>
          <p className="min-w-[230px] text-center text-sm font-semibold" aria-live="polite">
            {periodo.titulo}
            <span className="block text-xs font-normal text-muted-foreground">{totalDias} {totalDias === 1 ? 'día' : 'días'}</span>
          </p>
          <Button asChild variant="outline" size="icon" aria-label="Periodo siguiente" title="Mismo número de días, después">
            <Link href={hrefRango(periodo.siguiente)} onClick={confirmarSalida}><ChevronRight className="size-4" /></Link>
          </Button>
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Atajos de periodo">
          {([
            ['Esta semana', periodo.atajos.semana],
            ['Esta quincena', periodo.atajos.quincena],
            ['Este mes', periodo.atajos.mes],
          ] as const).map(([texto, rango]) => (
            <Button key={texto} asChild size="sm" variant={esActual(rango) ? 'default' : 'outline'}>
              <Link href={hrefRango(rango)} onClick={confirmarSalida} aria-current={esActual(rango) ? 'true' : undefined}>{texto}</Link>
            </Button>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <form onSubmit={verRango} className="flex flex-wrap items-end gap-2" aria-label="Elegir rango de fechas">
          <div className="space-y-1.5">
            <Label htmlFor={`${idBase}-desde`}>Desde</Label>
            <Input
              id={`${idBase}-desde`}
              type="date"
              value={desdeElegido}
              onChange={(e) => {
                const valor = e.target.value
                setDesdeElegido(valor)
                // Si el nuevo inicio deja el rango inválido, se propone una semana desde ahí
                if (valor && (hastaElegido < valor || hastaElegido > sumarDias(valor, MAX_DIAS_PROGRAMACION - 1))) {
                  setHastaElegido(sumarDias(valor, 6))
                }
              }}
              className="w-[160px]"
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${idBase}-hasta`}>Hasta</Label>
            <Input
              id={`${idBase}-hasta`}
              type="date"
              value={hastaElegido}
              min={desdeElegido || undefined}
              max={maximoHasta}
              onChange={(e) => setHastaElegido(e.target.value)}
              className="w-[160px]"
              required
              aria-describedby={errorRango ? `${idBase}-rango-error` : undefined}
            />
          </div>
          <Button type="submit" variant="secondary" disabled={Boolean(errorRango) || (desdeElegido === periodo.desde && hastaElegido === periodo.hasta)}>
            <CalendarRange className="size-4" aria-hidden="true" /> Ver días
          </Button>
          {errorRango && <p id={`${idBase}-rango-error`} role="alert" className="w-full text-xs text-destructive">{errorRango}</p>}
        </form>
        {children}
      </div>

      {periodo.aviso && (
        <p role="status" className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">{periodo.aviso}</p>
      )}
    </div>
  )
}
