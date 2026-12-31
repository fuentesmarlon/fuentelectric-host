// Tema del panel (claro u oscuro). La elección se guarda en una cookie del navegador, no en la
// sesión: por eso sigue ahí después de cerrar sesión. El servidor la lee antes de dibujar la
// página, así el panel ya llega con su color y no parpadea en blanco.
//  - Se escribe al pulsar el botón del sol/luna (components/dashboard/shell.tsx).
//  - src/proxy.ts la renueva en cada visita, para que no caduque mientras se use el sistema.
// Los colores del modo oscuro están en globals.css (.dark) y en tableros/dashboard.css.

export type Tema = 'claro' | 'oscuro'

export const COOKIE_TEMA = 'fte-tema'

/** 400 días: el máximo que aceptan los navegadores. */
export const DURACION_TEMA_SEG = 400 * 24 * 60 * 60

/** Cualquier valor que no sea «oscuro» (o si no hay cookie) es el tema claro. */
export const leerTema = (valor: string | undefined): Tema => (valor === 'oscuro' ? 'oscuro' : 'claro')

/** Texto de la cookie para guardarla desde el navegador (document.cookie). */
export const textoCookieTema = (tema: Tema, segura: boolean) =>
  `${COOKIE_TEMA}=${tema}; path=/; max-age=${DURACION_TEMA_SEG}; samesite=lax${segura ? '; secure' : ''}`
