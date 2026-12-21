#!/usr/bin/env python3
"""Ícone do MySecrets (escudo branco com o M vazado sobre o degradê noite) em todos os tamanhos.

    python3 scripts/brand_icon.py

A forma vem de um só lugar, o primeiro plano do ícone adaptativo do Android
(android/app/src/main/res/drawable/ic_launcher_foreground.xml); o fundo é o degradê
de ic_launcher_background.xml (#14123A → #3B1E7A). Gera:

    assets/icon.png, assets/icon.svg       app do PC (instaladores, janela, bandeja)
    src/renderer/logo.svg                  logo nas telas do app do PC
    chrome-extension/icons/logo.svg        logo no popup da extensão
    chrome-extension/icons/icon*.png       extensão (128 px com 16 px de margem, como pede a Chrome Web Store)
    site/public/img/icon.png               site e favicon
    android/.../mipmap-*/ic_launcher*.png  ícones antigos do Android (o adaptativo é o vetor)
"""
import os
import re

from PIL import Image, ImageChops, ImageDraw

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
RES = os.path.join(ROOT, 'android', 'app', 'src', 'main', 'res')
FOREGROUND = os.path.join(RES, 'drawable', 'ic_launcher_foreground.xml')
NIGHT_A = (20, 18, 58)
NIGHT_B = (59, 30, 122)
RADIUS = 0.225  # canto do quadrado arredondado, fração do lado


def gradient(w, h, a=NIGHT_A, b=NIGHT_B):
    """Degradê diagonal (canto superior esquerdo → inferior direito)."""
    small = Image.new('RGB', (64, 64))
    px = small.load()
    assert px is not None
    for y in range(64):
        for x in range(64):
            t = (x + y) / 126
            px[x, y] = tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))
    return small.resize((w, h), Image.Resampling.BILINEAR)


def flatten(d, steps=20):
    """Subcaminhos (listas de pontos) de um pathData só com comandos absolutos M L H V C Z."""
    toks = re.findall(r'[A-Za-z]|-?\d*\.?\d+', d)
    subs, cur, x, y, cmd, i = [], [], 0.0, 0.0, None, 0

    def num():
        nonlocal i
        i += 1
        return float(toks[i - 1])
    while i < len(toks):
        if toks[i].isalpha():
            cmd = toks[i]
            i += 1
            if cmd not in 'MLHVCZ':
                raise ValueError('comando não suportado: ' + cmd)
        if cmd == 'Z':
            if cur:
                subs.append(cur)
            cur = []
            continue
        if cmd == 'M':
            if cur:
                subs.append(cur)
            x, y = num(), num()
            cur = [(x, y)]
            cmd = 'L'
        elif cmd == 'L':
            x, y = num(), num()
            cur.append((x, y))
        elif cmd == 'H':
            x = num()
            cur.append((x, y))
        elif cmd == 'V':
            y = num()
            cur.append((x, y))
        elif cmd == 'C':
            x1, y1, x2, y2, x3, y3 = (num() for _ in range(6))
            for k in range(1, steps + 1):
                t = k / steps
                u = 1 - t
                cur.append((u ** 3 * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t ** 3 * x3,
                            u ** 3 * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t ** 3 * y3))
            x, y = x3, y3
    if cur:
        subs.append(cur)
    return subs


def icon_layers(size, ss=4):
    """Camadas do primeiro plano do ícone [(opacidade, máscara)], recortadas na área visível (18..90 de 108)."""
    xml = open(FOREGROUND, encoding='utf-8').read()
    out = []
    for attrs in re.findall(r'<path(.*?)/>', xml, re.S):
        color = re.search(r'fillColor="#([0-9A-Fa-f]{8})"', attrs).group(1)
        even_odd = 'evenOdd' in attrs
        S = size * ss
        k = S / 72
        mask = Image.new('L', (S, S), 0)
        for poly in flatten(re.search(r'pathData="([^"]+)"', attrs).group(1)):
            tmp = Image.new('L', (S, S), 0)
            ImageDraw.Draw(tmp).polygon([((px - 18) * k, (py - 18) * k) for px, py in poly], fill=255)
            mask = ImageChops.difference(mask, tmp) if even_odd else ImageChops.lighter(mask, tmp)
        out.append((int(color[:2], 16) / 255, mask.resize((size, size), Image.Resampling.LANCZOS)))
    return out


def paste_icon(canvas, size, at=(0, 0)):
    """Desenha o primeiro plano do ícone (branco) sobre a imagem."""
    for alpha, mask in icon_layers(size):
        canvas.paste((255, 255, 255), at, mask.point(lambda v: round(v * alpha)))


def icon(size=512):
    img = gradient(size, size, NIGHT_A, NIGHT_B)
    paste_icon(img, size)
    return img


def rounded_icon(size, margin=0.0, radius=RADIUS):
    """Ícone num quadrado arredondado com fundo transparente em volta (margem = fração do lado)."""
    ss = 4
    S = size * ss
    m = round(S * margin)
    art = icon(S - 2 * m).convert('RGBA')
    mask = Image.new('L', art.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, art.width - 1, art.height - 1], radius=art.width * radius, fill=255)
    out = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    out.paste(art, (m, m), mask)
    return out.resize((size, size), Image.Resampling.LANCZOS)


def round_icon(size):
    ss = 4
    S = size * ss
    art = icon(S).convert('RGBA')
    mask = Image.new('L', (S, S), 0)
    ImageDraw.Draw(mask).ellipse([0, 0, S - 1, S - 1], fill=255)
    out = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    out.paste(art, (0, 0), mask)
    return out.resize((size, size), Image.Resampling.LANCZOS)


def svg():
    """O ícone em SVG (área visível do ícone adaptativo: 18..90 de 108)."""
    xml = open(FOREGROUND, encoding='utf-8').read()
    d = re.search(r'pathData="([^"]+)"', xml).group(1)
    a = '#%02X%02X%02X' % NIGHT_A
    b = '#%02X%02X%02X' % NIGHT_B
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="18 18 72 72" width="72" height="72">'
            '<defs><linearGradient id="ms-bg" gradientUnits="userSpaceOnUse" x1="18" y1="18" x2="90" y2="90">'
            f'<stop offset="0" stop-color="{a}"/><stop offset="1" stop-color="{b}"/></linearGradient></defs>'
            f'<rect x="18" y="18" width="72" height="72" rx="{72 * RADIUS:.1f}" fill="url(#ms-bg)"/>'
            f'<path fill="#fff" fill-rule="evenodd" d="{d}"/></svg>\n')


def main():
    def path(*p):
        return os.path.join(ROOT, *p)
    rounded_icon(1024, margin=0.03).save(path('assets', 'icon.png'), optimize=True)
    for p in (path('assets', 'icon.svg'), path('src', 'renderer', 'logo.svg'), path('chrome-extension', 'icons', 'logo.svg')):
        open(p, 'w', encoding='utf-8').write(svg())
    ext = path('chrome-extension', 'icons')
    for px in (16, 32, 48):
        rounded_icon(px).save(os.path.join(ext, f'icon{px}.png'), optimize=True)
    rounded_icon(128, margin=16 / 128).save(os.path.join(ext, 'icon128.png'), optimize=True)
    rounded_icon(256, margin=0.03).save(path('site', 'public', 'img', 'icon.png'), optimize=True)
    for dens, px in (('mdpi', 48), ('hdpi', 72), ('xhdpi', 96), ('xxhdpi', 144), ('xxxhdpi', 192)):
        rounded_icon(px).save(os.path.join(RES, f'mipmap-{dens}', 'ic_launcher.png'), optimize=True)
        round_icon(px).save(os.path.join(RES, f'mipmap-{dens}', 'ic_launcher_round.png'), optimize=True)
    os.makedirs(path('assets', 'icons'), exist_ok=True)  # Linux: um PNG por tamanho (dock e menu)
    for px in (16, 24, 32, 48, 64, 128, 256, 512, 1024):
        rounded_icon(px).save(path('assets', 'icons', f'{px}x{px}.png'), optimize=True)
    print('ok')


if __name__ == '__main__':
    main()
