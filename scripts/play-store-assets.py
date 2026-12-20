#!/usr/bin/env python3
"""Gera as imagens da ficha do MySecrets na Google Play.

    python3 scripts/play-store-assets.py <capturas> [saída]

<capturas> tem uma pasta por idioma (pt, en) com as telas do app tiradas no
emulador (1080x2280): setup, unlock, list, detail, settings, list-dark,
detail-mfa-dark. A saída (padrão android/fastlane/metadata/android) segue o
formato do fastlane supply:

    <idioma>/images/icon.png                 512x512
    <idioma>/images/featureGraphic.png       1024x500
    <idioma>/images/phoneScreenshots/N.png   1080x1920 (9:16, a Play aceita até 2:1)

O ícone é desenhado a partir do próprio ícone adaptativo do app
(android/app/src/main/res/drawable/ic_launcher_foreground.xml): escudo branco com
o M vazado sobre o degradê noite #14123A → #3B1E7A.
"""
import os

import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont

INDIGO = (79, 70, 229)
VIOLET = (147, 51, 234)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from brand_icon import NIGHT_A, NIGHT_B, icon, paste_icon  # noqa: E402  (mesmo desenho do ícone do app)


def gradient(w, h, a=INDIGO, b=VIOLET):
    import brand_icon
    return brand_icon.gradient(w, h, a, b)
FONT_DIR = '/usr/share/fonts/truetype/noto'
BOLD = os.path.join(FONT_DIR, 'NotoSans-Bold.ttf')
REGULAR = os.path.join(FONT_DIR, 'NotoSans-Regular.ttf')

LOCALES = {
    'pt': ('pt-BR', {
        'list': 'Todas as suas senhas e códigos MFA num só lugar',
        'detail': 'Copie a senha e o código MFA com um toque',
        'unlock': 'Protegido pela sua senha mestra e pela digital',
        'settings': 'Preenche logins nos apps e no navegador',
        'setup': 'O mesmo cofre do PC, pelo Google Drive',
        'list-dark': 'Tema escuro automático',
        'detail-mfa-dark': 'Códigos MFA sempre à mão',
    }, 'Suas senhas, MFA e passkeys\nno celular e no PC'),
    'en': ('en-US', {
        'list': 'All your passwords and MFA codes in one place',
        'detail': 'Copy the password and MFA code with one tap',
        'unlock': 'Protected by your master password and fingerprint',
        'settings': 'Fills in logins in apps and the browser',
        'setup': 'The same vault as your PC, via Google Drive',
        'list-dark': 'Automatic dark theme',
        'detail-mfa-dark': 'MFA codes always at hand',
    }, 'Your passwords, MFA and passkeys\non your phone and PC'),
}
ORDER = ['list', 'detail', 'unlock', 'settings', 'setup', 'list-dark', 'detail-mfa-dark']


def rounded(img, r):
    m = Image.new('L', img.size, 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, img.width - 1, img.height - 1], radius=r, fill=255)
    out = Image.new('RGBA', img.size)
    out.paste(img, (0, 0), m)
    return out


def phone(shot, width):
    """Captura num aparelho: moldura escura, cantos arredondados."""
    s = shot.convert('RGB').resize((width, round(shot.height * width / shot.width)), Image.Resampling.LANCZOS)
    bezel = max(8, width // 60)
    body = Image.new('RGB', (s.width + 2 * bezel, s.height + 2 * bezel), (17, 17, 27))
    body = rounded(body, width // 12 + bezel)
    body.alpha_composite(rounded(s, width // 12), (bezel, bezel))
    return body


def wrap(draw, text, font, max_w):
    lines, cur = [], ''
    for word in text.split():
        t = (cur + ' ' + word).strip()
        if draw.textlength(t, font=font) <= max_w:
            cur = t
        else:
            lines.append(cur)
            cur = word
    lines.append(cur)
    return lines


def screenshot(shot, caption, dark):
    W, H = 1080, 1920
    bg = gradient(W, H, NIGHT_A, NIGHT_B) if dark else gradient(W, H)
    canvas = bg.convert('RGBA')
    d = ImageDraw.Draw(canvas)
    font = ImageFont.truetype(BOLD, 66)
    lines = wrap(d, caption, font, 920)
    y = 120 if len(lines) > 1 else 160
    for line in lines:
        w = d.textlength(line, font=font)
        d.text(((W - w) / 2, y), line, font=font, fill='white')
        y += 84
    dev = phone(shot, 820)
    top = max(400, y + 60)
    shadow = Image.new('RGBA', canvas.size, (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle([(W - dev.width) // 2, top + 24, (W + dev.width) // 2, top + dev.height + 24], radius=80, fill=(0, 0, 0, 110))
    canvas.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(28)))
    canvas.alpha_composite(dev, ((W - dev.width) // 2, top))
    return canvas.convert('RGB')


def feature(shot, tagline):
    W, H = 1024, 500
    canvas = gradient(W, H, NIGHT_A, NIGHT_B).convert('RGBA')
    d = ImageDraw.Draw(canvas)
    logo = 104
    paste_icon(canvas, logo, (64, 118))
    d.text((176, 112), 'MySecrets', font=ImageFont.truetype(BOLD, 76), fill='white')
    # o texto não pode passar por baixo do aparelho (x ≥ 600): a fonte diminui até caber
    lines = tagline.split('\n')
    pt = 36
    while pt > 24 and max(d.textlength(t, font=ImageFont.truetype(REGULAR, pt)) for t in lines) > 500:
        pt -= 1
    y = 262
    for line in lines:
        d.text((76, y), line, font=ImageFont.truetype(REGULAR, pt), fill=(255, 255, 255, 235))
        y += round(pt * 1.4)
    dev = phone(shot, 300)
    canvas.alpha_composite(dev.crop((0, 0, dev.width, H - 60)), (W - dev.width - 80, 60))
    return canvas.convert('RGB')


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    src = sys.argv[1]
    out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(__file__), '..', 'android', 'fastlane', 'metadata', 'android')
    for short, (locale, captions, tagline) in LOCALES.items():
        base = os.path.join(out, locale, 'images')
        shots_dir = os.path.join(base, 'phoneScreenshots')
        os.makedirs(shots_dir, exist_ok=True)
        icon().save(os.path.join(base, 'icon.png'))
        feature(Image.open(os.path.join(src, short, 'list.png')), tagline).save(os.path.join(base, 'featureGraphic.png'))
        for n, name in enumerate(ORDER, 1):
            shot = Image.open(os.path.join(src, short, name + '.png'))
            screenshot(shot, captions[name], name.endswith('dark')).save(os.path.join(shots_dir, f'{n}_{name}.png'))
        print('ok', locale)


if __name__ == '__main__':
    main()
