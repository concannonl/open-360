import pathlib
src=pathlib.Path('src'); out=pathlib.Path('dist'); out.mkdir(exist_ok=True)
html=(src/'index.html').read_text()
js='\n'.join((src/f).read_text() for f in ['demux.js','reader.js','audio.js','motion.js','render.js','mux.js','app.js'])
html=html.replace('<!--SCRIPTS-->','<script>\n'+js+'\n</script>')
(out/'jfdi-360-poc.html').write_text(html); print(len(html))
