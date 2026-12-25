# Lector EPUB de regalo

Un regalo de amigo secreto: se toca el lazo, se abre la caja y aparece un lector de libros EPUB. Sin cuentas ni inicio de sesión; todo funciona en el navegador.

## Cómo funciona

- **Regalo:** pantalla navideña en lila con un lazo. Un clic (o un toque en el móvil) lo abre.
- **Libro:** si existe `libro/libro.epub`, se abre solo. Si no, se pide subir un archivo `.epub`, que queda guardado en ese navegador.
- **Lectura:** se pasa de página tocando los lados, deslizando o con las flechas del teclado. Hay índice, tamaño de letra, tres colores de página y se recuerda dónde te quedaste.

## Verlo en tu equipo

```bash
python3 -m http.server 8000
```

Luego abre `http://localhost:8000`.

## Publicarlo

Es un sitio estático: en GitHub, *Settings → Pages → Deploy from a branch → main*.

## Estructura

- `index.html`: regalo y lector
- `css/styles.css`: estilos y temas
- `js/epub.js`: lectura del EPUB
- `js/app.js`: regalo, paginado y ajustes
- `vendor/jszip.min.js`: JSZip 3.10.1 (MIT)
