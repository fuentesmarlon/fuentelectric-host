import { type NextRequest } from 'next/server'
import { updateSession } from '@/utils/supabase/middleware'
import { COOKIE_TEMA, DURACION_TEMA_SEG, leerTema } from '@/lib/tema'

// En Next.js 16 el antiguo "middleware" se llama "proxy": corre antes de cada página.
// Aquí solo se renuevan la sesión de Supabase y el tema, y se decide a dónde redirigir;
// las reglas están en src/utils/supabase/middleware.ts.
export async function proxy(request: NextRequest) {
  const respuesta = await updateSession(request)

  // Renueva la preferencia de modo claro/oscuro para que no caduque. Solo al abrir o recargar
  // una página: las peticiones en segundo plano podrían pisar un cambio recién hecho.
  const tema = request.cookies.get(COOKIE_TEMA)?.value
  if (tema && request.headers.get('sec-fetch-dest') === 'document') {
    respuesta.cookies.set(COOKIE_TEMA, leerTema(tema), {
      path: '/',
      maxAge: DURACION_TEMA_SEG,
      sameSite: 'lax',
      secure: request.nextUrl.protocol === 'https:',
    })
  }
  return respuesta
}

// No pasan por el proxy: archivos internos de Next, el favicon, las imágenes y /monitoring
// (por donde los errores del navegador llegan a Sentry, ver next.config.ts; si pasara por
// aquí, a quien no ha iniciado sesión se le redirigiría al login y sus errores se perderían).
export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|monitoring|.*\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
