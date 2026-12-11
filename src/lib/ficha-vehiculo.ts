import type { TipoCombustible } from '@prisma/client'

// Etiquetas del tipo de combustible de la ficha técnica (enum TipoCombustible en schema.prisma).
// Se usa `import type` para no incluir @prisma/client en el bundle del navegador; si se agrega
// o quita un valor en el enum, TypeScript marcará error aquí hasta actualizar la lista.
export const COMBUSTIBLE_LABELS: Record<TipoCombustible, string> = {
  GASOLINA: 'Gasolina',
  DIESEL: 'Diésel',
  HIBRIDO: 'Híbrido',
  ELECTRICO: 'Eléctrico',
  OTRO: 'Otro',
}

// Días antes del vencimiento del seguro en que se avisa en la tabla de vehículos.
export const DIAS_AVISO_SEGURO = 30

export type EstadoSeguro = 'SIN_DATO' | 'VIGENTE' | 'POR_VENCER' | 'VENCIDO'

// `vencimiento` es una fecha "solo día" (YYYY-MM-DD o Date a medianoche UTC) y `hoyIso`
// el día operativo de hoy en formato YYYY-MM-DD (todayIsoDate() de lib/form-validation.ts).
export function estadoSeguro(vencimiento: Date | string | null | undefined, hoyIso: string): EstadoSeguro {
  if (!vencimiento) return 'SIN_DATO'
  const venceIso = typeof vencimiento === 'string' ? vencimiento.slice(0, 10) : vencimiento.toISOString().slice(0, 10)
  if (venceIso < hoyIso) return 'VENCIDO'
  const dias = (Date.parse(`${venceIso}T00:00:00Z`) - Date.parse(`${hoyIso}T00:00:00Z`)) / 86_400_000
  return dias <= DIAS_AVISO_SEGURO ? 'POR_VENCER' : 'VIGENTE'
}
