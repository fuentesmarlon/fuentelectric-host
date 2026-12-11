'use client'

import { startTransition, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { TipoCombustible } from '@prisma/client'
import { useDashboardAction } from '@/components/dashboard/feedback'
import { guardarFichaVehiculo } from './actions'
import { COMBUSTIBLE_LABELS, estadoSeguro } from '@/lib/ficha-vehiculo'
import { formatearIsoCorto, formatearFechaHoraOperativa } from '@/lib/form-validation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/dashboard/ui'
import { FileText, LoaderCircle, Save, AlertTriangle } from 'lucide-react'

// Ficha tal como llega desde page.tsx (fechas ya convertidas a texto YYYY-MM-DD).
export type FichaVehiculoVista = {
  placa: string | null
  marca: string | null
  modelo: string | null
  anio: number | null
  color: string | null
  numeroChasis: string | null
  numeroMotor: string | null
  combustible: TipoCombustible | null
  cilindrada: string | null
  kilometraje: number | null
  tarjetaCirculacion: string | null
  aseguradora: string | null
  numeroPoliza: string | null
  vencimientoSeguro: string
  fechaAdquisicion: string
  observaciones: string | null
  actualizadoEn: string
}

type Campo = {
  name: keyof FichaVehiculoVista
  label: string
  placeholder?: string
  type?: 'text' | 'number' | 'date'
  mayusculas?: boolean
}

const IDENTIFICACION: Campo[] = [
  { name: 'placa', label: 'Placa', placeholder: 'Ej. C-123BCD', mayusculas: true },
  { name: 'marca', label: 'Marca', placeholder: 'Ej. Toyota' },
  { name: 'modelo', label: 'Modelo / línea', placeholder: 'Ej. Hilux' },
  { name: 'anio', label: 'Año', placeholder: 'Ej. 2022', type: 'number' },
  { name: 'color', label: 'Color', placeholder: 'Ej. Blanco' },
]

const TECNICOS: Campo[] = [
  { name: 'numeroChasis', label: 'No. de chasis (VIN)', placeholder: '17 caracteres', mayusculas: true },
  { name: 'numeroMotor', label: 'No. de motor', mayusculas: true },
  { name: 'cilindrada', label: 'Cilindrada', placeholder: 'Ej. 2,400 cc' },
  { name: 'kilometraje', label: 'Kilometraje actual', placeholder: 'Ej. 125000', type: 'number' },
]

const DOCUMENTOS: Campo[] = [
  { name: 'tarjetaCirculacion', label: 'No. tarjeta de circulación' },
  { name: 'aseguradora', label: 'Aseguradora', placeholder: 'Ej. Seguros G&T' },
  { name: 'numeroPoliza', label: 'No. de póliza' },
  { name: 'vencimientoSeguro', label: 'Vencimiento del seguro', type: 'date' },
  { name: 'fechaAdquisicion', label: 'Fecha de adquisición', type: 'date' },
]

function CamposGrupo({ titulo, campos, ficha, idBase, children }: {
  titulo: string
  campos: Campo[]
  ficha: FichaVehiculoVista | null
  idBase: string
  children?: ReactNode
}) {
  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-semibold text-foreground">{titulo}</legend>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {children}
        {campos.map((campo) => {
          const id = `${idBase}-${campo.name}`
          const valor = ficha?.[campo.name]
          return (
            <div key={campo.name} className="space-y-1.5">
              <Label htmlFor={id}>{campo.label}</Label>
              <Input
                id={id}
                name={campo.name}
                type={campo.type ?? 'text'}
                inputMode={campo.type === 'number' ? 'numeric' : undefined}
                min={campo.type === 'number' ? 0 : undefined}
                placeholder={campo.placeholder}
                defaultValue={valor === null || valor === undefined ? '' : String(valor)}
                className={campo.mayusculas ? 'uppercase' : undefined}
                autoComplete="off"
              />
            </div>
          )
        })}
      </div>
    </fieldset>
  )
}

export function FichaVehiculoDialog({ vehiculo, hoyIso }: {
  vehiculo: { id: string; codigo: string; ficha: FichaVehiculoVista | null }
  hoyIso: string
}) {
  const [open, setOpen] = useState(false)
  const [error, action, isPending] = useDashboardAction(
    guardarFichaVehiculo,
    `Ficha técnica de la unidad ${vehiculo.codigo} guardada.`,
  )
  const wasPending = useRef(false)
  const ficha = vehiculo.ficha
  const idBase = `ficha-${vehiculo.id}`

  useEffect(() => {
    if (wasPending.current && !isPending && !error) setOpen(false)
    wasPending.current = isPending
  }, [isPending, error])

  // Se envía con onSubmit (y no con action={...}) para que, si hay un error de validación,
  // React no limpie el formulario y no se pierda lo que ya se escribió.
  const enviar = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const datos = new FormData(e.currentTarget)
    startTransition(() => action(datos))
  }

  const seguro = estadoSeguro(ficha?.vencimientoSeguro, hoyIso)

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          title={ficha ? 'Ver / editar ficha técnica' : 'Llenar ficha técnica'}
          aria-label={`Ficha técnica de la unidad ${vehiculo.codigo}`}
        >
          <FileText className="w-4 h-4" />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Ficha técnica · {vehiculo.codigo}</DialogTitle>
          <DialogDescription>
            Datos de identificación, técnicos y documentos de la unidad. Todos los campos son
            opcionales; puedes llenarlos poco a poco.
            {ficha && <> Última actualización: {formatearFechaHoraOperativa(new Date(ficha.actualizadoEn))}.</>}
          </DialogDescription>
        </DialogHeader>

        {(seguro === 'VENCIDO' || seguro === 'POR_VENCER') && (
          <p role="status" className={`flex items-start gap-2 rounded-md border px-3 py-2 text-sm ${seguro === 'VENCIDO' ? 'border-destructive/30 bg-destructive/5 text-destructive' : 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300'}`}>
            <AlertTriangle className="size-4 mt-0.5 shrink-0" aria-hidden="true" />
            {seguro === 'VENCIDO'
              ? `El seguro venció el ${formatearIsoCorto(ficha!.vencimientoSeguro)}.`
              : `El seguro vence el ${formatearIsoCorto(ficha!.vencimientoSeguro)}.`}
          </p>
        )}

        <form onSubmit={enviar} className="space-y-5">
          <input type="hidden" name="vehiculoId" value={vehiculo.id} />

          <CamposGrupo titulo="Identificación" campos={IDENTIFICACION} ficha={ficha} idBase={idBase} />

          <CamposGrupo titulo="Datos técnicos" campos={TECNICOS} ficha={ficha} idBase={idBase}>
            <div className="space-y-1.5">
              <Label htmlFor={`${idBase}-combustible`}>Combustible</Label>
              <Select name="combustible" defaultValue={ficha?.combustible ?? 'SIN_DATO'}>
                <SelectTrigger id={`${idBase}-combustible`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="SIN_DATO">Sin especificar</SelectItem>
                  {(Object.keys(COMBUSTIBLE_LABELS) as TipoCombustible[]).map((c) => (
                    <SelectItem key={c} value={c}>{COMBUSTIBLE_LABELS[c]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </CamposGrupo>

          <CamposGrupo titulo="Documentos y seguro" campos={DOCUMENTOS} ficha={ficha} idBase={idBase} />

          <div className="space-y-1.5">
            <Label htmlFor={`${idBase}-observaciones`}>Observaciones</Label>
            <textarea
              id={`${idBase}-observaciones`}
              name="observaciones"
              rows={3}
              maxLength={1000}
              defaultValue={ficha?.observaciones ?? ''}
              placeholder="Accesorios, equipo instalado, detalles a tomar en cuenta…"
              className="w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none transition-[color,box-shadow] placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
            />
          </div>

          {error && (
            <p role="alert" className="text-sm text-destructive rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2">
              {error}
            </p>
          )}

          <DialogFooter className="dashboard-form-footer">
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={isPending}>
              Cancelar
            </Button>
            <Button type="submit" disabled={isPending}>
              {isPending ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : <Save className="size-4" aria-hidden="true" />}
              {isPending ? 'Guardando…' : 'Guardar ficha'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
