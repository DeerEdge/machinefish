// Plays the film while it's in view; with reduced motion it waits for its own controls.
const film = document.querySelector('video')
if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
  film.controls = false
  new IntersectionObserver(
    ([e]) => (e.isIntersecting ? film.play().catch(() => (film.controls = true)) : film.pause()),
    {
      threshold: 0.2,
    },
  ).observe(film)
}
