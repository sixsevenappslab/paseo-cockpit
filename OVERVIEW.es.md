Cockpit reúne las sesiones no archivadas de Paseo y una vista unificada por harness (`claude`, `codex`, `opencode`, `antigravity`) en una pantalla completa y en una vista lateral opcional a altura completa. Su tarjeta resumen en la barra lateral muestra en vivo, a través de los hosts conectados, los contadores de sesiones que requieren atención, activas, pendientes de revisión, pendientes de respuesta y terminadas, y abre Cockpit filtrado al estado pulsado. Al elegir **Settings → Sidebar → Sidebar view → Cockpit** se sustituye la lista de workspaces de la barra lateral por Cockpit a altura completa, con un selector para volver a Workspaces en un toque.

Cada sesión muestra su modelo con el icono del harness y, cuando el proveedor lo facilita, el porcentaje de contexto usado junto a la capacidad total (por ejemplo, `39% · 1M` o `40% · 0.2M`). Estas cifras provienen del snapshot actual de Paseo y pueden ir con retraso durante un turno activo o bajar tras compactar. Los datos que faltan se muestran como no disponibles, nunca como cero. El nivel de razonamiento, modo, rama, insignia de pull request y directorio de trabajo aparecen cuando están disponibles.

## Cómo funciona

Pulsa una sesión para abrir su conversación en Paseo, o marca entre 1 y 30 sesiones para mostrar el menú Acciones y enviar un mensaje, continuar, ejecutar un atajo personalizado, programar reanudación por cuota o archivarlas en lote. El botón `/` de cada fila abre sus comandos: tus atajos personalizados, `/clear` (abre una sesión vacía con el mismo workspace, modelo y modo, y archiva la actual) y `/exit` (la archiva); ambos piden confirmación. La lista también incluye sesiones de otros hosts conectados, que desde aquí solo se pueden abrir, y un filtro por host. Además ofrece búsqueda por texto en cliente, filtros combinables (harness, estado, proyecto, tipo de agente y rango de actividad), chips borrables y ordenación por prioridad, actividad reciente o porcentaje de contexto. Los mensajes y atajos añaden un breve bloque informativo de contexto de Cockpit (ID y nombre de sesión, último estado observado y acción elegida), salvo si el texto es un comando como `/compact`, que se envía tal cual para que el harness lo ejecute; no concede permisos extra y refleja el estado previo al envío.

Antes de ejecutar una acción que pueda interrumpir un turno activo o afectar a subagentes, Cockpit explica el impacto y pide confirmación explícita. Si el estado de la sesión cambia tras la revisión, la acción se rechaza y debe revisarse de nuevo. Que un mensaje sea aceptado significa que Paseo aceptó la petición, no que la tarea haya finalizado.

La reanudación automática por cuota espera a que vuelva la cuota oficial de Paseo (`paseo usage`) de una sesión detenida y envía el prompt de continuación configurado junto al bloque de contexto. Solo se ofrece para sesiones que no estén trabajando, ni archivadas, ni esperando un permiso, y solo cuando una ventana aplicable está agotada con hora de reinicio conocida. Al llegar el reinicio vuelve a leer la cuota oficial y solo envía si todas las ventanas aplicables tienen margen; si no, reintenta con espera progresiva hasta 20 comprobaciones u 8 días. Si alguien reanuda o modifica la sesión mientras tanto, no se envía nada. Los trabajos activos se guardan en disco y sobreviven a recargas del plugin. Un trabajo marcado como no confirmado tras una interrupción no se reintenta nunca de forma automática.

## Configuración

Cockpit requiere Paseo `0.22.1` o posterior. La interfaz cliente funciona en escritorio, web, iOS y Android; las funciones del daemon están probadas en Linux y macOS. Consulta `README.md` en el repositorio para las instrucciones de instalación.

Configura el comportamiento por host de daemon en **Settings → Plugins → Cockpit**:

- **Idioma:** `Auto` sigue el idioma de Paseo con respaldo en inglés; también puedes elegir `English` o `Español` manualmente.
- **Prompt de continuación:** texto opcional usado por Continuar y por las reanudaciones por cuota (por defecto `Continue` en inglés o `Continúa` en español, máximo 200 caracteres).
- **Atajos personalizados:** hasta 10 atajos por host (ID, etiqueta y prompt de hasta 1.000 caracteres), resueltos estrictamente en el daemon al ejecutarse.
- **Resúmenes IA de sesión:** desactivado por defecto. Al activarlo, envía hasta 8.000 caracteres del último mensaje del asistente de cada sesión en reposo a `opencode` o `claude` (respaldo) para generar un resumen breve.
- **Leer transcripts de Claude Code:** desactivado por defecto. Al activarlo, lee hasta 512 KiB del final de los ficheros coincidentes en `~/.claude/projects` para detectar directorios de worktrees.
- **Consultar pull requests de GitHub:** activado por defecto. Ejecuta `gh pr list` en ramas no principales para mostrar insignias de PR.
- **Activar snapshot local de uso de tokens:** desactivado por defecto y bloqueado salvo que `COCKPIT_USAGE_SCRIPT` esté definido en el entorno del daemon. No se pueden introducir rutas ejecutables desde los ajustes del cliente.
- **Consumo y créditos de abliteration.ai:** activado por defecto. Registra la fuente de uso `abliteration-ai` en Paseo y muestra su saldo en USD dentro de la tarjeta `opencode`. Si no hay clave API configurada, no descubre cuentas ni realiza peticiones de red.

Variables de entorno opcionales del daemon: `COCKPIT_USAGE_SCRIPT` (ruta a un script opcional de uso de tokens), `COCKPIT_PYTHON` (intérprete de Python, por defecto `python3`), `COCKPIT_HARNESS_ROOT` (directorio raíz unificado opcional para configuraciones de harness), `ABLIT_KEY` (clave API opcional para el saldo de `abliteration.ai`, añadida como cuenta cuando difiere de `auth.json` de OpenCode), `PASEO_HOME` (home alternativo de Paseo), `PASEO_CLI` (ruta alternativa del CLI de Paseo), `XDG_STATE_HOME` y `XDG_CONFIG_HOME`.

## Acceso a datos, almacenamiento y límites

Cockpit ejecuta estos subprocesos en el daemon mediante `execFile` sin shell:

- `paseo usage` (con `--home` si está configurado) para consultar cuotas oficiales y verificar reanudaciones por cuota.
- `git` para inspeccionar ramas y worktrees del repositorio.
- `gh` (`gh pr list`) solo cuando **Consultar pull requests de GitHub** está activado.
- `opencode` o `claude` CLI solo cuando **Resúmenes IA de sesión** está activado explícitamente; esto envía hasta 8.000 caracteres de texto del asistente al proveedor de modelos configurado.
- El script definido en `COCKPIT_USAGE_SCRIPT` solo cuando tanto la variable de entorno como el ajuste **Activar snapshot local de uso de tokens** están activos.

Lecturas de ficheros locales en el host del daemon:

- Metadatos de login de CLIs (`~/.claude/.credentials.json`, `~/.codex/auth.json`, `~/.local/share/opencode/auth.json`, `~/.gemini/antigravity-cli/antigravity-oauth-token`): comprueba solo existencia, tamaño, fecha de modificación y bits de permiso de lectura. Login OK significa que el fichero existe y es reciente, no que el proveedor siga aceptándolo.
- Fuente de uso de abliteration.ai (si está activa): lee únicamente la clave `abliteration-ai` de `${XDG_DATA_HOME:-~/.local/share}/opencode/auth.json` (o `ABLIT_KEY` del entorno del daemon) solo para enviar `GET https://api.abliteration.ai/v1/credits` con cabecera Bearer. La clave nunca se incluye en entradas, informes, logs ni interfaz.
- Tamaño y configuración del harness: cuenta ficheros de instrucciones, entradas de skills y claves de hooks en ficheros JSON de los directorios estándar de usuario (o `COCKPIT_HARNESS_ROOT`).
- Transcripts de Claude Code: lee hasta 512 KiB del final de ficheros `.jsonl` coincidentes bajo `~/.claude/projects` solo cuando **Leer transcripts de Claude Code** está activado.

Estado local escrito bajo `${XDG_STATE_HOME:-~/.local/state}/paseo-cockpit/`: `prefs.json` (secciones plegadas), `resume-jobs.json` (cola de reanudaciones por cuota), `usage.lock` (bloqueo temporal de refresco; `usage.json` lo escribe el script externo y Cockpit solo lo lee si está activo) y `briefs.json` junto a los directorios temporales `brief-cwd/` y `brief-opencode-*/` (solo si los resúmenes IA están activos). Las revisiones de acciones permanecen en memoria. Cockpit no incluye telemetría ni contador de aperturas de pantalla.

Límites conocidos:

- Carga hasta 200 sesiones no archivadas de Paseo por refresco (`PAGE_LIMIT = 200`).
- Muestra solo los subagentes gestionados por Paseo; no sondea subagentes internos externos.
- Permite seleccionar hasta 30 sesiones por lote y hasta 30 reanudaciones por cuota activas (máximo 20 comprobaciones u 8 días).
- Los shims `.cmd` de CLI en Windows no están probados oficialmente.
- La navegación a conversaciones depende de que el cliente Paseo exponga los callbacks de navegación.
