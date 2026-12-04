# MCN: catálogo Manager SQL — 2026-10-20

## Política MCN vigente — 2026-12-04: todas las existencias

MCN muestra la ficha y los precios de los artículos activos devueltos por Consulta_sql 195 con stock positivo, cero, negativo o no informado. La disponibilidad sigue siendo verdadera sólo con stock positivo; cero y negativos se muestran como «Sin disponibilidad», sin inventar unidades. La regla se aplica también a datos en caché y sugerencias mediante `loadQrConfig`/`normalizeQrProduct`, exclusivamente para el tenant canónico MCN. Otros dominios conservan su política anterior.

La API de Manager debe devolver las filas: Asisto no recupera artículos omitidos por el SQL. Una respuesta vacía para MCN sigue siendo HTTP404 `product_not_found`; no se interpreta como stock cero. No se modifica la URL, clave, lista LP1 ni el filtro de artículos inactivos. No requiere actualizar el APK: la app utiliza la ficha web central.

Reemplaza para MCN la política 5.00.301 de sólo stock descrita debajo. Publicación y comprobaciones operativas pendientes hasta verificarlas en AWS y Mecan.

## Política anterior 5.00.301: sólo stock

El negocio confirmó que la exclusión de stock cero es intencional y solicitó reactivar la API nueva. Se exige disponibilidad positiva también al normalizar artículos SQL leídos de caché; se omiten en sugerencias y no se muestra precio de productos sin disponibilidad. Respuesta vacía: HTTP404 `product_unavailable`, detalle público “Producto sin stock o no disponible. Podés consultar al vendedor o escanear otro producto.” No se afirma stock cero cuando la consulta no distingue un código inexistente. No se consulta el endpoint anterior como fallback. Lista LP1 sin cambios; caché mantiene su antigüedad/renovación existentes.

La URL configurada en `settings.behavior:MCN.qr_api_url` apunta a `Api_Consultas_Generales/Consulta_sql`, `sql_id=195`. La credencial se conserva exclusivamente en configuración privada del servidor. No incluirla en documentos, logs ni HTML. No se ofrece ejecución de SQL arbitrario.

La acción conversacional MCN `consulta_articulos` migra a la misma URL; otras acciones permanecen intactas. El adaptador HTTP sólo actúa sobre el nuevo pathname: convierte patrones heredados `%texto%`, `%codbarra:...` y `sku:...` al contrato de filtros, sin modificar integraciones legacy de otros dominios. La ficha normaliza también los resultados comerciales del asesor, preservando la lista configurada.

GET con un parámetro `filtros=tipo:SKU;busqueda:<código>`, `BARRA` para códigos numéricos de 8 a 14 caracteres y `ALTERNATIVOS` para texto. Se codifica mediante URLSearchParams; se rechazan separadores de filtros en la entrada. Ceros iniciales conservados; si BARRA devuelve vacío se prueba SKU para códigos internos numéricos. Múltiples artículos con la misma barra: 409, nunca selección arbitraria. Artículos inactivos excluidos.

El adaptador convierte campos minúsculos a sus alias previos: `precio_lp1` → `Precio_Lp1`, etc. No modifica `qr_field_price`, listas adicionales, etiquetas, moneda ni notas. MCN al migrar utiliza Precio_Lp1, ARS, sin listas adicionales. No presume IVA, descuentos ni conversiones.

Las búsquedas generales eliminan palabras conversacionales y usan ALTERNATIVOS, ordenado por puntaje descendente (no es probabilidad). Las solicitudes de similares en una ficha usan las dos primeras palabras de su descripción para ampliar candidatos, excluyen el artículo original y filtran por precio cuando se pide más barato. Presentan resultados de catálogo sin afirmar equivalencia técnica, compatibilidad ni mayor potencia. La extracción de dos palabras es heurística y no asegura encontrar todos los similares; las comparaciones técnicas siguen requiriendo el flujo asesor. Las consultas deterministas no llaman al modelo. Preguntas técnicas y foto explícita mantienen su flujo existente. Historial y catálogo de conversación siguen registrándose. Sin resultados se informa que no se encontraron alternativas, sin inventar artículos ni recurrir automáticamente a IA.

Caché existente separada por URL/origen: cambiar endpoint invalida el origen anterior sin borrar datos. Mantiene límite de concurrencia, timeout, coalescencia y reintento GET. APIs y otros tenants sin cambio de configuración conservan contrato anterior.

AWS principal aloja la API de productos. Los servicios dedicados AWS/Mecan redirigen `/qr/MCN` a HTTPS público para cámara; no replicar endpoints de productos ni claves al navegador. En Mecan se publica el mismo adaptador como paquete verificable. Su DB local no tiene configuración de catálogo MCN: no crear una copia artificial ni credenciales innecesarias; el destino HTTPS central utiliza la configuración autoritativa. No se modifica nginx, accesos locales, colas ni sincronización. Verificar ambos destinos y registrar releases activos antes de anunciar finalización.

Observación del contrato: para PROM-52G, la API anterior informó LP1 101518,56 y la nueva 101519 en la prueba. Se conserva la lista, pero el redondeo proviene del nuevo endpoint; el adaptador no altera importes. Si se requieren centavos idénticos, debe corregirse el cálculo/serialización de precio_lp1 en Manager.

Compatibilidad de transporte: se aceptan tanto arrays JSON ya decodificados como JSON textual que Axios deja sin transformar. La prueba contra el endpoint publicado detectó este segundo caso; se restableció transitoriamente la configuración anterior, se agregó regresión y se repitió contra Manager real antes de reactivar la migración.

Migración explícita: `scripts/migrate_mcn_catalog_sql.cjs` recibe URL privada por stdin, valida host/base/release y LP1, conserva una copia de los campos modificados dentro de `settings` con ID `migration:MCN:catalog-sql:20261020` y actualiza únicamente endpoint y acción de artículos. No imprimir el documento de respaldo: contiene configuración privada. No crear configuración de catálogo artificial en la DB de turnero local.

Incidencia Mostrar más info: nginx registró conexión rechazada al backend el 20/10/2026 16:34:59 ART, durante reinicio de publicación 16:34:53–16:34:58 (el proceso aún inicializaba). No prueba ausencia de datos del artículo ni fallo persistente de Manager. El cliente no expone errores crudos de Cloudflare/proveedor: informa indisponibilidad temporal en español y libera controles. No reintenta POST de IA automáticamente. Una pestaña anterior necesita recarga para incorporar esta presentación. Prueba browser con respuesta 520 interceptada, sin IA ni escrituras comerciales.

## Publicación de todas las existencias MCN

`deploy/turnero/patch-mcn-all-stock.cjs` aplica sólo las tres condiciones de la política al runtime instalado, con anclas exactas e idempotencia. `release-mcn-all-stock.sh` clona la release activa, conserva cola/scanner/autenticación y cambia el enlace con rollback ante error de salud. Requiere el SHA integrado del PR. Destinos: AWS principal, turnero AWS y turnero local Mecan. No publica íntegramente main, no cambia configuración Mongo ni activa el auto-deploy detenido. Staging se conserva mientras la validación aislada usa datos sintéticos.

Pruebas focalizadas: 38/38 con Node 24; stock 2/0/-3 por SKU y barra con caché, ausencia de artículo, aislamiento entre MCN y otro dominio y alternativas sin stock. Antes de publicar, comparar la huella del módulo activo con su base y verificar el diff y CI del PR.
