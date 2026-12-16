# DownQChallenge

Web del torneo individual de clasificatoria Solo/Duo.

## Arrancar la web con el servidor
Hace falta Node.js 22 o superior.
1. Copia `.env.example` como `.env` y rellena `ADMIN_PASSWORD` y `RIOT_API_KEY`.
2. `node server.js`
3. Web: http://localhost:3000 · Panel de admin: http://localhost:3000/admin.html (botón «Admin» arriba).

El servidor guarda todo en `data/torneo.json` y busca partidas en Riot cada `SYNC_MINUTES` minutos.
Cuentan todas las clasificatorias Solo/Duo (cola 420) de cada jugador empezadas entre las fechas del reto, las juegue
solo o con alguien en dúo (Riot no dice si iban juntos). Las partidas repetidas (remake) no cuentan.

Si `data/torneo.json` es de cuando el torneo era por parejas, al arrancar se pasa solo a jugadores: cada miembro conserva
su Riot ID y su enlace personal, recibe el saldo de conchas que tenía su dúo y un enlace de OBS nuevo. Las partidas se
vuelven a buscar en Riot. La copia de antes del cambio queda en `data/torneo-parejas.json`.

La web está en `public/`, que es lo único que se reparte. El código del servidor, `.env` y `data/` quedan fuera.

### Con Live Server
1. En «Run and Debug» elige **Servidor para Live Server** y pulsa F5.
2. Pulsa **Go Live**: todas las páginas funcionan en http://127.0.0.1:5500 y se recargan al guardar cambios.

Live Server reparte solo `public/` y reenvía `/api` al puerto 3000 (`.vscode/settings.json`). Si cambias `PORT` en `.env`,
cámbialo también ahí. Live Server se abre a toda la red local: no lo uses en redes wifi que no sean de confianza, y no
vuelvas a poner `/` como carpeta raíz, porque se podría leer `data/`.

Con el servidor apagado, la portada enseña los datos de ejemplo de `public/js/data.js` y las demás páginas avisan.

## Panel de admin
- Pegar una clave nueva de Riot: se prueba, se guarda en `.env` y se usa al momento sin reiniciar. Con claves de desarrollo
  muestra una cuenta atrás de 24 h desde que la pegas (en naranja cuando quedan menos de 2 h).
- Añadir, editar y borrar jugadores con su Riot ID (`Nombre#TAG`). Si se cambia por otra cuenta, se quitan sus partidas de Riot.
- A cada jugador se le puede poner un nombre propio (sale en toda la web en vez del de su Riot ID) y su canal de Twitch.
- Directos de Twitch: pega el Client ID y el Client Secret de una app de [dev.twitch.tv](https://dev.twitch.tv/console/apps)
  (o ponlos en `TWITCH_CLIENT_ID` y `TWITCH_CLIENT_SECRET`). Cada minuto se mira quién está emitiendo y en la clasificación
  le sale «En directo», que lleva a su canal.
- Cambiar las fechas del reto.
- «Buscar partidas ahora» para no esperar a la búsqueda automática.
- Ver las partidas de cada jugador, quitar una detectada por error (no vuelve a contarse) o añadir victorias/derrotas a mano.

## Buscador de jugadores
`jugadores.html` (botón «Jugadores» arriba): buscas un Riot ID y ves su perfil al estilo de las webs de estadísticas,
con el diseño del torneo:
- Puesto, rango del torneo y PRZPOINTS; en cada partida del torneo, cuántos PRZPOINTS dio y si subió o bajó.
- Rango real de LoL (Solo/Duo y Flexible).
- Historial con filtros (todas, Solo/Duo, Flexible, torneo): campeón, KDA, CS, daño, visión, objetos, hechizos, runas
  y los 10 jugadores; al desplegar, el marcador completo y la página de runas.
- Campeones más jugados con su build habitual (objetos, hechizos y runas) calculada con las partidas cargadas.

Se puede buscar a cualquier jugador del servidor; debajo sale siempre la lista de inscritos para llegar rápido a ellos.
Cada visitante puede hacer 30 búsquedas por minuto, para no agotar el límite de la clave de Riot. Las partidas se guardan en `data/partidas/` y no se vuelven a pedir a Riot.
Las imágenes vienen de Data Dragon, el repositorio oficial de Riot.

## SERF SHELLS
Un jugador le lanza una concha a otro: le sale en OBS con un mensaje de voz opcional (10 s) y una ruleta elige su castigo.
- **Cada jugador tiene** su saldo de conchas, su enlace personal (para lanzar), su enlace de OBS y sus castigos.
- **Admin** (sección «Serf Shells» del panel): dar y quitar conchas a cada jugador; darle castigos y quitárselos; copiar, cambiar y probar enlaces; editar la ruleta (de 2 a 16 castigos); pausar lanzamientos o audios; y
  terminar, reactivar o anular lanzamientos y borrar sus audios.
- **Jugadores** (`serf-shells.html`): entran con su enlace personal, graban un mensaje con efectos de voz
  (`public/js/voz.js`), lo escuchan tal como sonará, lanzan, ven sus castigos y copian el enlace de OBS.
- **OBS** (`obs.html`): fuente «Navegador» de 1920×1080. Arriba a la izquierda salen los castigos activos, qué hay que
  hacer. Si el enlace está en varios OBS, cada uno se identifica aparte, así que si uno está cerrado u oculto, el aviso le espera.
- Los enlaces son secretos. Al cambiar el enlace personal de un jugador, cambia también su enlace de OBS.
- El código del servidor está en `serf.js`; los datos, en `data/torneo.json`, y los audios, en `data/audios/`.
- Para que lo usen los demás, la web tiene que estar en internet **con HTTPS**: sin él no se puede grabar con el micrófono.
  Si hay un proxy delante, tiene que permitir conexiones largas (SSE) y peticiones de 1 MB.

## Clips de DownQClipper
El bot de Twitch **DownQClipper** (carpeta `../DownQClipper`) clipea el directo de un jugador unos segundos después de una jugada
que le avisa el **DownQ Client**: triple kill, quadrakill o pentakill, robo de Barón, dragón o Heraldo, ace, primera sangre
o racha de muertes.
La web los enseña en el apartado «Clips» de la portada: recientes o mejores (por la puntuación del bot), con filtro por jugador.
El vídeo no se descarga: se ve con el reproductor oficial de Twitch, que solo funciona con HTTPS (o en `localhost`).
- **En la web** (`.env` o variables de Railway): `CLIPPER_URL=https://clipper.downqchallenge.com` y
  `CLIPPER_WEBHOOK_SECRET` (genera uno con `openssl rand -hex 32`). Opcional: `CLIPPER_TORNEO` con el slug de la edición.
- **En el bot** (`.env` de DownQClipper): `WEB_WEBHOOK_URL=https://<dominio de la web>/api/webhooks/downqclipper`,
  `WEB_WEBHOOK_SECRET` con el mismo valor, y el dominio de la web en `EMBED_PARENTS` y `CORS_ORIGINS`.
- Cada 5 minutos la web pide al bot todos los clips publicados, así que funciona aunque el webhook falle; el webhook
  hace que salgan (o desaparezcan, si los rechazas en el panel del bot) al momento. Se guardan en `data/clips.json`.
- En el panel de admin, «Clips automáticos» dice si el bot contesta, y en cada jugador con canal sale si tiene el bot
  activo y el botón «Copiar enlace de alta»: el jugador lo abre con su cuenta de Twitch y autoriza al bot.
- **SERF SHELLS y BORRUT SHELL**: cuando el OBS de un jugador enseña el resultado de la ruleta (o el campeón/rol de la
  segunda ruleta), la web avisa al bot (`POST {CLIPPER_URL}/api/shells`, firmado con `CLIPPER_WEBHOOK_SECRET`) y este
  clipea el directo de quien la recibe. Un clip por lanzamiento aunque tenga varios OBS; las pruebas no se clipean.
  Hace falta que el jugador tenga su canal de Twitch puesto y el bot activo en él.
- El código está en `clipper.js`, y la portada en `public/js/clips.js`.

## Widget de música (DownQMusic)
En «Widgets OBS», cada jugador tiene el widget **Música** (`obs-musica.html#k=<enlace de OBS>`, fuente de 640×160):
la canción que suena con su portada, la plataforma y la barra de progreso. Se esconde solo cuando no suena nada
(y también en pausa, con el botón «Copiar enlace (se oculta en pausa)», que añade `&hide=paused`).
- **DownQ Client** (lo más fácil, sin vincular cuentas): el cliente lee lo que suena en Spotify o YouTube Music con el
  control multimedia de Windows (Ajustes → Tu música) y lo manda a la web con la clave personal de SERF SHELLS que el
  jugador ya pegó en él (`src/main/musicWeb.ts` del cliente). Basta con poner el enlace del widget en OBS.
- Otras formas, para quien no use el cliente (en la página salen plegadas):
- **Spotify**: el jugador pulsa «Vincular Spotify» y autoriza con su cuenta. Antes, el organizador crea una app en
  [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard) (Web API) con la Redirect URI que sale en el panel de
  admin (`https://<web>/api/musica/spotify/callback`) y pega su Client ID y Client Secret en «Spotify para el widget de música»
  (o en `SPOTIFY_CLIENT_ID` y `SPOTIFY_CLIENT_SECRET`). En modo desarrollo, Spotify solo deja entrar a las cuentas añadidas en
  **User Management** de la app. La web solo pregunta a Spotify mientras el widget está abierto en algún OBS.
- **YouTube Music**: no tiene API, así que un userscript (Tampermonkey) en music.youtube.com manda lo que suena. Se instala
  con el botón «Instalar script», que lleva dentro la clave de música del jugador.
- **App de escritorio en Linux**: `../DownQMusic` con `./start.sh --web https://<web> --clave <clave de música>` (el comando
  sale copiado en la página).
- La clave de música solo sirve para decir qué suena; el jugador puede cambiarla en la página. Los tokens de Spotify y las
  claves van en `data/musica.json`, aparte de `torneo.json`. El código está en `musica.js` y `public/js/obs-musica.js`.

## Publicarla en Railway
Netlify solo sirve para páginas estáticas y funciones cortas, así que no puede ejecutar `server.js`. En Railway funciona todo:
1. **New Project** → elige este repositorio de GitHub. Railway lo arranca con `npm start`.
2. Añade un **volumen** al servicio con la ruta `/data`. **Sin él se pierden los datos en cada actualización.**
3. En **Variables** del servicio: `ADMIN_PASSWORD` (larga, con letras y símbolos). Opcionales: `RIOT_REGION`,
   `RIOT_PLATFORM` y `SYNC_MINUTES`. No hace falta poner ni `HOST` ni `PORT`.
4. En **Settings → Networking**, pulsa **Generate Domain**. La dirección ya lleva HTTPS.
5. Entra en `/admin.html`, pega la clave de Riot, añade los jugadores y copia desde ahí los enlaces de SERF SHELLS.

Cada `git push` a `main` actualiza la web, con un corte de unos segundos: no lo hagas en mitad del torneo. La clave de Riot
pegada en el panel se guarda en el volumen y tiene prioridad sobre la variable `RIOT_API_KEY`. Los datos de tu ordenador
y los de Railway son independientes. No pongas más de una réplica: el servidor guarda el estado en memoria.

## Qué editar
- `public/js/rules.js`: reglas de PRZPOINTS y rangos (las usan la web y el servidor). El torneo es individual. Reglas:
  - Todos los jugadores empiezan en Hierro IV con 0 PRZPOINTS. Rangos iguales que en LoL (Hierro … Aspirante).
  - Victoria +30, derrota -10. Con 100 PRZPOINTS se sube de división (lo que sobra se conserva).
  - Los PRZPOINTS no bajan de 0. Con 0, una derrota solo hace bajar de división si es la 3.ª seguida; se empieza en la división de abajo con 70.
  - De Hierro IV no se baja. Maestro, Gran Maestro y Aspirante no tienen divisiones (también 100 para pasar al siguiente).
  - Orden: rango y PRZPOINTS; empate → % de victorias; luego menos partidas.
  - En la consola del navegador, `DDQRules.simulate("VVDDD")` muestra cómo queda un historial.
- `public/js/data.js`: solo datos de ejemplo para ver la web sin servidor. Los datos reales están en `data/torneo.json`.
- `data/torneo.json`: lo crea el servidor; las puntuaciones (`config.puntos`) se cambian ahí.
- `public/css/styles.css`: colores y tipografías (variables al principio del archivo).
- `public/js/intro.js`: la animación de bienvenida (dura unos 4,5 s; se puede saltar con el botón, Esc o Enter).
- `public/img/`: identidad del torneo.
  - `logo.svg` / `logo.png`: escudo completo (corona, laurel y cinta).
  - `mark.svg`: versión reducida (solo el escudo), usada como favicon y en la barra superior.
  - `banner.svg` / `banner.png`: cabecera de 1500×500 para Discord, Twitter, etc. Si cambian las fechas, edita el texto de abajo en `banner.svg`.
