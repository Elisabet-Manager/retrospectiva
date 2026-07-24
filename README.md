# 🃏 Retro Flesip — retrospectivas como juego de cartas

Web para hacer retrospectivas anónimas en equipo, estilo juego de cartas:
cada persona escribe su respuesta, su carta cae boca abajo a un montón en el
centro de la mesa, y la facilitadora las baraja y las va descubriendo una a una.
Nadie sabe nunca de quién es cada carta.

## Cómo funciona

- **La facilitadora (admin)** crea la retro en la página principal: pone nombre,
  los emails del equipo y un mensaje final secreto para cada persona.
  Obtiene dos enlaces: el suyo de admin y el de jugadores para compartir.
- **El equipo** entra con el enlace, elige su email, se pone nombre y animalito 🦊.
- **2 rondas**: "¿Qué hicimos bien?" y "¿En qué podemos mejorar?" (esta con
  propuesta de mejora obligatoria). Entre rondas hay turno de comentarios extra.
- Cronómetro opcional (1/2/3/5 min) que solo controla la admin.
- Las cartas reveladas se pueden **votar con emojis y comentar** (todo anónimo).
- Al final: **fuegos artificiales** 🎆, mensaje secreto personal para cada uno,
  y un **resumen imprimible/PDF** con todas las respuestas sin autoría.

## Tecnología

- Web estática (HTML/CSS/JS sin build) publicada en **GitHub Pages**.
- Estado compartido en tiempo real con **Firebase Realtime Database**.
- La configuración de Firebase vive en `js/firebase-config.js` (es pública por diseño).

## Desarrollo local

Basta con servir la carpeta:

```bash
python3 -m http.server 8080
```

y abrir `http://localhost:8080`.
