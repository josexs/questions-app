# P1 · Reconciliación de cierre del inventario

**Base:** `origin/main` en `81e6024` (PR #41 integrada), más el cierre P1 de
esta rama. **Estado:** documento vivo de la PR de cierre.

## Criterio

- **RESUELTO**: implementación y prueba que lo demuestra.
- **PARCIAL**: cubierto en parte.
- **PENDIENTE**: falta implementación o decisión.
- **DESCARTADO**: no era un bug o se decidió no hacerlo.
- **FUERA DE ALCANCE**: evolutivo, no corrección.

## Inventario

| ID       | Hallazgo                                                                 | Estado                | Evidencia                                                                                                                                                                                                  |
| -------- | ------------------------------------------------------------------------ | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0-1     | Sesiones y expulsión tras gracia / socket reemplazado                    | RESUELTO (mecanismos) | Restauración explícita, coordinación de pestañas, heartbeat y diagnóstico integrados. Los incidentes originales del playtest nunca se atribuyeron a una causa única: `docs/audits/P0-ROOMS-ROOT-CAUSE.md`. |
| P0-2     | Restauración silenciosa de sesión                                        | RESUELTO              | Oferta explícita «Sesión guardada… Reanudar / Empezar de cero».                                                                                                                                            |
| P0-3     | Conflicto entre pestañas                                                 | RESUELTO              | Web Locks/BroadcastChannel + takeover explícito (`tab-session.ts`, E2E-M1/M2).                                                                                                                             |
| P0-4     | Diagnóstico e instrumentación                                            | RESUELTO              | Logs estructurados, `/health` y contadores.                                                                                                                                                                |
| P0-5     | «Ir al inicio» ejecuta salir de la sala                                  | RESUELTO              | Ahora siempre pide confirmación antes de abandonar (`requestLeave` → modal → `leaveRoom` una sola vez). Las limpiezas automáticas (expiración, sesión inválida, takeover) no muestran modal.               |
| P1-A     | UX-VOT-01 empates en clasificación                                       | RESUELTO              | PR #34, `rankByScore` + posiciones compartidas.                                                                                                                                                            |
| P1-B     | UX-MOB-01 overflow móvil                                                 | RESUELTO              | PR #35, E2E responsive 390/320.                                                                                                                                                                            |
| P1-C     | UX-TXT-01 reloj del servidor                                             | RESUELTO              | PR #36, `ClockSync`.                                                                                                                                                                                       |
| P1-D     | UX-VOT-02 votantes activos y expiración                                  | RESUELTO              | PR #38, `activeEligibleIds`, expiración durante votación.                                                                                                                                                  |
| P1-E     | UX-TXT-02 cuenta atrás de resultados                                     | RESUELTO              | PR #37, `resultsNextText` / `resultsTimerText`.                                                                                                                                                            |
| P1-F     | UX-VOT-03 lista de votantes pendientes                                   | RESUELTO              | PR #39, `pendingVoters`, E2E-PV.                                                                                                                                                                           |
| P1-G.2   | UX-TXT-03 / UX-GEN-02 feedback de respuesta y voto                       | RESUELTO              | PR #40, `action-state.ts`, E2E-SF.                                                                                                                                                                         |
| P1-G.3   | UX-GEN-02 inicio, revancha y valoración                                  | RESUELTO              | PR #41, `host-action-state.ts`, `rating-action-state.ts`, E2E-RA.                                                                                                                                          |
| P1-G.3.1 | Correlación de consultas `my_rating`                                     | RESUELTO              | PR #41, `rating-query:` + E2E-RA-07.                                                                                                                                                                       |
| P1-F1    | UX-VOT-04 tally completo                                                 | RESUELTO              | Esta PR: panel «Recuento de votos» en resultados, `tallyRows`, E2E-TALLY.                                                                                                                                  |
| P1-F2    | UX-GEN-01 / D3-H1 restauración de partida terminada                      | RESUELTO              | Esta PR: la sala `finished` se restaura en la pantalla final, E2E-RF-01.                                                                                                                                   |
| P1-F3    | UX-MOB-03 validación móvil                                               | RESUELTO              | Esta PR: contexto móvil táctil, vertical/horizontal, 320 px, E2E-MOB. Limitación: teclado nativo no simulable.                                                                                             |
| P1-F4    | D3-H2 snapshot del mazo                                                  | RESUELTO              | Esta PR: `questionQueue` fijada al iniciar; pruebas de dominio y de servidor.                                                                                                                              |
| P1-D3    | Autovoto §2/§7 de la especificación                                      | PENDIENTE (producto)  | La implementación mantiene la excepción de 2 votantes; la contradicción del documento no se decide aquí.                                                                                                   |
| P1-M2    | UX-MOB-02 alias del topbar                                               | DESCARTADO            | La UI limita el alias y hace wrap sin desbordar; no era un bug.                                                                                                                                            |
| D2.4     | Instrumentación E2E                                                      | FUERA DE ALCANCE      | Trabajo independiente en el worktree reservado.                                                                                                                                                            |
| Varios   | Retención de salas/sesiones, heartbeat avanzado, packs/mutadores/demo/TV | FUERA DE ALCANCE      | Evolutivos o decisiones de producto no definidas.                                                                                                                                                          |

## Notas

- **P0-5:** abandonar la sala exige confirmación explícita («Quedarme» /
  «Abandonar sala») en las cinco entradas voluntarias. Cancelar conserva
  sesión, sala, partida y selecciones; confirmar ejecuta `leaveRoom()` una
  única vez. Las limpiezas automáticas no pasan por la modal.

- No se reabre ningún hallazgo ya resuelto: la comprobación es contra
  `origin/main` actual, no contra los informes antiguos.
- Los límites móviles reales (teclado nativo de iOS, gestos del sistema) no se
  pueden validar en navegador automatizado y se documentan como limitación.
