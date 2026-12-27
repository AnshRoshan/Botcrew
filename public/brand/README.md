# Botcrew artwork

The brief → crew → schedule → review timeline is original, procedurally modeled artwork for Botcrew. The speech bubble, three specialist figures, clock, and check shield illustrate a task moving through stages. No stage is a real workspace state, schedule, approval or live activity indicator.

`crew-network.webp` is rendered in Blender 4.3.2 (Cycles, CPU, 40 samples, alpha rendered at 1280 × 760, cropped to 1280 × 440 and composited over pure black). The reproducible source scene is [render-crew-network.py](../../scripts/design/render-crew-network.py), containing only machined meshes, curves, lighting and camera, no external models, textures, fonts or data.

From a clean checkout with Blender and Python Pillow installed:

```sh
blender -b -t 2 -P scripts/design/render-crew-network.py
python3 -c 'from PIL import Image; a=Image.open("public/brand/crew-network.png").convert("RGBA").crop((0,160,1280,600)); b=Image.new("RGBA", a.size, (0,0,0,255)); b.alpha_composite(a); b.convert("RGB").save("public/brand/crew-network.webp", quality=86, method=6)'
```

The intermediate PNG is not shipped. Render output may differ slightly across Blender or CPU versions. The deployed asset uses no JavaScript renderer, WebGL requirement, external requests, or autoplay. The app includes only a short entrance animation when reduced motion is not requested.
