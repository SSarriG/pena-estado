# Estado de la tesorería de la Peña

Página pública con quién ha pagado la cuota del mes, el saldo de la cuenta y los botes de eventos.

- Las páginas no están en este repo. `/api/pagina` las lee del repo privado de tesorería (`SSarriG/tesoreria-pena`, carpeta `web/`) y las sirve. No subas aquí HTML ni `estado.json`: un fichero suelto tapa la ruta y enseña una copia vieja.
- `api/` y `lib/`: las funciones que usan la página y el bot.

Solo se publican nombres de pila con la inicial del apellido, estado de pago y saldo. Nunca importes por persona ni movimientos.

Página: https://pena-estado.vercel.app
