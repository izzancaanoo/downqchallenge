/*
 * Datos de ejemplo para ver la web sin servidor (con el servidor, los datos reales salen de data/torneo.json).
 *
 * El torneo es individual: cada jugador es una entrada del ranking.
 * Todos empiezan en Hierro IV con 0 PRZPOINTS. Rango, PRZPOINTS, victorias,
 * derrotas y últimas 5 se calculan solos a partir del historial de partidas:
 *   - Victoria: +30 PRZPOINTS. Al llegar a 100 se sube de división (lo que sobra se conserva).
 *   - Derrota: -10 PRZPOINTS, sin bajar de 0.
 *   - Con 0 PRZPOINTS no se pierde nada más, salvo que sea la 3.ª derrota seguida:
 *     entonces se baja una división y se empieza en ella con 70 PRZPOINTS.
 *   - Hierro IV es el suelo: de ahí no se baja.
 *   - Maestro, Gran Maestro y Aspirante no tienen divisiones; también se pasa de uno a otro
 *     con 100 PRZPOINTS, y en Aspirante los puntos se acumulan sin tope.
 *
 * nombre, tag: Riot ID del jugador
 * partidas:    todas sus partidas en el reto, de la más antigua a la más reciente
 *              (V = victoria, D = derrota). Añade una letra al final tras cada partida.
 * cambio:      puestos ganados (+) o perdidos (-) desde la última actualización
 */
window.DDQ = {
  config: {
    inicio: "2026-12-21T17:00:00+01:00",
    fin: "2026-12-28T17:00:00+01:00",
    puntos: {
      victoria: 30,          // PRZPOINTS por victoria
      derrota: -10,          // PRZPOINTS por derrota
      porDivision: 100,      // PRZPOINTS para subir de división
      derrotasParaBajar: 3,  // derrotas seguidas con 0 PRZPOINTS para bajar
      alBajar: 70            // PRZPOINTS con los que se empieza tras bajar
    }
  },
  jugadores: [
    { nombre: "Jugador 1",  tag: "#EUW", partidas: "VVDVVVDVVDVVVDDVVVDVVVVDVVDVVVDVVDVVVVDV", cambio: 1 },
    { nombre: "Jugador 2",  tag: "#EUW", partidas: "VDVVDVVVDDVVDVVVDVDVVVDDVVVDVVDVVDVVDD", cambio: -1 },
    { nombre: "Jugador 3",  tag: "#EUW", partidas: "VVVDVVDVVVVDVDVVVDVVDVVVDV", cambio: 2 },
    { nombre: "Jugador 4",  tag: "#EUW", partidas: "DVDVVDDVVDVDVVDDVVDVDVVDDVVDVVD", cambio: 0 },
    { nombre: "Jugador 5",  tag: "#EUW", partidas: "VVVVDDDDDDDDDDVVVDDDDDDDD", cambio: -2 },
    { nombre: "Jugador 6",  tag: "#EUW", partidas: "DDDVDDVDVVDDDVDD", cambio: 0 },
    { nombre: "Jugador 7",  tag: "#EUW", partidas: "VVDVDVVDVVDDVVVDVD", cambio: 1 },
    { nombre: "Jugador 8",  tag: "#EUW", partidas: "DVVDDVDDVDDV", cambio: -1 }
  ]
};
