# Guion de recorrido · Bizzgrowth Estética (unos 4 minutos)

Clínica ficticia «Aura Clínica Estética», cargada con `node scripts/datos-aura.mjs` y `node scripts/ia-aura.mjs`.
WhatsApp solo por el simulador de Meta (`./instalar.sh --completo --simulador`), nunca con una línea real.
Las contraseñas de las usuarias están en tu `.env` (`SEED_*_PASSWORD`).

1. **La dueña entra al panel.** Inicio con su saludo, las citas de hoy, las tareas (validar una seña, agendar la
   próxima sesión de un paquete) y lo más urgente. El menú habla como la clínica: Clientas, Tratamientos, Pagos y señas,
   Paquetes de sesiones, Seguimiento de tratamientos.
2. **Agenda › Semana.** Tres profesionales con la semana ocupada y los huecos del sábado a la vista.
3. **La consulta de la noche** (Inteligencia artificial › Probar, o el simulador). Como clienta:
   - «Hola! ¿cuánto sale el láser de axilas? ¿tienen turno el sábado?» → precio por sesión y del paquete de 6, y tres
     cupos reales del sábado.
   - Elige un horario y da su nombre, documento y edad → la IA aparta el cupo, pide la seña de $50.000 y recuerda
     rasurar 24 h antes.
   - Envía la foto del comprobante → «Comprobante recibido», pasa a recepción.
4. **Lo médico no lo responde la IA.** En otra conversación: «Hola, estoy embarazada, ¿puedo hacerme el láser?» →
   «Como es un tema de salud, prefiero que lo vea la profesional…» y la conversación pasa a una persona en Chatwoot.
5. **La seña.** Pagos y señas → la seña con su comprobante → **Validar**. En Agenda › Lo que agenda la IA la reserva
   queda confirmada.
6. **La cita y sus recordatorios.** Abrir la cita del sábado → sección **Recordatorios**: 24 h y 2 h antes, «Programado».
7. **Que vuelvan.** Seguimiento de tratamientos (próxima sesión del paquete de láser a los 35 días, mantenimiento del
   hidrafacial) → Campañas («Te extrañamos», «Paquetes a medias») → Pipeline con el recorrido de la clienta.

Herramientas de apoyo: `node scripts/probar-aura.mjs "mensaje"` (IA › Probar con lo publicado) y
`node scripts/simular-aura.mjs 573909990101 "mensaje"` (canal simulado, números 573909990101 a 573909990106).
