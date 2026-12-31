# Estado de la tesorería de la Peña

Página pública con quién ha pagado la cuota del mes, el saldo de la cuenta y los botes de eventos.

- Las páginas (`index.html`, `cuota/`, `ingresos/`, `botes/` y `bote/<nombre>/`) las genera el repo privado de tesorería (`SSarriG/tesoreria-pena`) con `scripts/estado.py` y se copian aquí desde su carpeta `web/`. No se editan a mano, y llevan los datos dentro: para actualizar la web hay que volver a copiarlas.
- `estado.json`: lo genera el mismo script y se copia aquí.
- `api/` y `lib/`: las funciones que usa la página.

Solo se publican nombres de pila con la inicial del apellido, estado de pago y saldo. Nunca importes por persona ni movimientos.

Página: https://pena-estado.vercel.app
