# 字体子集：从源码里收齐游戏会显示的字，把两款开源字体裁成很小的 woff2，放进 public/fonts/。
#
#   python3 -I tools/fonts/build.py <志莽行书 ZhiMangXing-Regular.ttf> <朱雀仿宋 ZhuqueFangsong-Regular.ttf>
#
# 需要 fontTools 与 brotli（建一个虚拟环境装：python3 -m venv v && v/bin/pip install fonttools brotli，再用 v/bin/python -I 跑）。
# 原件不放进项目：
#   志莽行书 Zhi Mang Xing（SIL OFL 1.1）https://github.com/google/fonts/tree/main/ofl/zhimangxing
#   朱雀仿宋 Zhuque Fangsong v0.212（SIL OFL 1.1）https://github.com/TrionesType/zhuque/releases
# 改了界面上的字（新的题字、诗句、地名……）就重跑一次；缺的字会落到系统字体上（看得出来，但不会出错）。
import json, os, re, sys

from fontTools import subset
from fontTools.ttLib import TTFont, newTable

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(ROOT, 'public', 'fonts')


def tokens(src):
    """TS 源码里的字符串字面量（跳过注释）"""
    i, n = 0, len(src)
    out = []
    while i < n:
        c = src[i]
        if src.startswith('//', i):
            j = src.find('\n', i)
            i = n if j < 0 else j
        elif src.startswith('/*', i):
            j = src.find('*/', i + 2)
            i = n if j < 0 else j + 2
        elif c in '"\'':
            j = i + 1
            buf = []
            while j < n and src[j] != c:
                if src[j] == '\\':
                    buf.append(src[j:j + 2])
                    j += 2
                    continue
                if src[j] == '\n':
                    break
                buf.append(src[j])
                j += 1
            out.append(('s', ''.join(buf)))
            i = j + 1
        elif c == '`':
            j = i + 1
            buf = []
            depth = 0
            while j < n:
                if src[j] == '\\':
                    buf.append(src[j:j + 2])
                    j += 2
                    continue
                if src[j] == '`' and depth == 0:
                    break
                if src.startswith('${', j):
                    depth += 1
                elif src[j] == '}' and depth > 0:
                    depth -= 1
                buf.append(src[j])
                j += 1
            s = ''.join(buf)
            # 着色器模板里的注释不算
            s = '\n'.join(l for l in s.split('\n') if not l.strip().startswith('//'))
            s = re.sub(r'/\*.*?\*/', '', s, flags=re.S)
            out.append(('t', s))
            i = j + 1
        else:
            i += 1
    return out


def charset():
    chars = set()
    for d, _, files in os.walk(os.path.join(ROOT, 'src')):
        for f in files:
            if not f.endswith('.ts'):
                continue
            src = open(os.path.join(d, f), encoding='utf-8').read()
            for _, s in tokens(src):
                for ch in s:
                    if ord(ch) > 127:
                        chars.add(ch)
    for ch in open(os.path.join(ROOT, 'index.html'), encoding='utf-8').read():
        if ord(ch) > 127:
            chars.add(ch)
    return chars


PUNCT = '，。、；：？！“”‘’（）《》〈〉「」『』〔〕【】—…·・～　'
ASCII = ''.join(chr(c) for c in range(0x20, 0x7f))
# 标题字：只给几处大字用（题名、颜料名、卷首·终、暂歇、长卷的题名）
DISPLAY = set('留白石绿赭石青朱砂泥金卷首终暂歇·')


def add_vmtx(f):
    """补竖排度量：竖排时一字一格，不被浏览器按行高拉长"""
    if 'vmtx' in f:
        return
    upm = f['head'].unitsPerEm
    top = f['OS/2'].sTypoAscender
    glyf = f['glyf']
    vmtx = newTable('vmtx')
    vmtx.metrics = {}
    tsbs = []
    for gn in f.getGlyphOrder():
        g = glyf[gn]
        tsb = (top - g.yMax) if getattr(g, 'numberOfContours', 0) and hasattr(g, 'yMax') else 0
        vmtx.metrics[gn] = (upm, tsb)
        tsbs.append(tsb)
    vhea = newTable('vhea')
    vhea.tableVersion = 0x00011000
    vhea.ascent = upm // 2
    vhea.descent = -(upm // 2)
    vhea.lineGap = 0
    vhea.advanceHeightMax = upm
    vhea.minTopSideBearing = min(tsbs)
    vhea.minBottomSideBearing = 0
    vhea.yMaxExtent = upm
    vhea.caretSlopeRise = 0
    vhea.caretSlopeRun = 1
    vhea.caretOffset = 0
    vhea.reserved1 = vhea.reserved2 = vhea.reserved3 = vhea.reserved4 = 0
    vhea.metricDataFormat = 0
    vhea.numberOfVMetrics = len(vmtx.metrics)
    f['vhea'] = vhea
    f['vmtx'] = vmtx


def build(src, out, chars, family):
    f = TTFont(src)
    o = subset.Options()
    o.flavor = 'woff2'
    o.layout_features = ['*']
    o.name_IDs = ['*']
    o.name_languages = ['*']
    o.notdef_outline = True
    o.hinting = False
    o.desubroutinize = True
    s = subset.Subsetter(o)
    s.populate(unicodes=[ord(c) for c in chars])
    s.subset(f)
    add_vmtx(f)
    # 改名：子集是修改版，不和用户自己装的同名字体混（这两款都没有保留字名）
    for rec in f['name'].names:
        if rec.nameID in (1, 4, 16, 21):
            rec.string = family
        elif rec.nameID in (6, 20):
            rec.string = family.replace(' ', '')
        elif rec.nameID == 3:
            rec.string = family + ';subset'
    have = set(chr(u) for u in f.getBestCmap())
    f.flavor = 'woff2'
    f.save(out)
    return os.path.getsize(out), sorted(c for c in chars if c not in have and c.strip())


def main():
    if len(sys.argv) < 3:
        print(__doc__ or '用法见文件头')
        sys.exit(2)
    zmx, zq = sys.argv[1], sys.argv[2]
    os.makedirs(OUT, exist_ok=True)
    body = charset() | set(PUNCT) | set(ASCII)
    a, miss_a = build(zmx, os.path.join(OUT, 'liubai-title.woff2'), DISPLAY, 'Liubai Title')
    b, miss_b = build(zq, os.path.join(OUT, 'liubai-text.woff2'), body, 'Liubai Text')
    han = sum(1 for c in body if 0x3400 <= ord(c) <= 0x9fff)
    print(f'title  {len(DISPLAY):4d} 字  {a / 1024:6.1f} KB  缺：{"".join(miss_a) or "无"}')
    print(f'text   {len(body):4d} 码位（汉字 {han}）  {b / 1024:6.1f} KB  缺：{"".join(miss_b) or "无"}')
    json.dump({'title': ''.join(sorted(DISPLAY)), 'text': ''.join(sorted(body))}, open(os.path.join(os.path.dirname(__file__), 'charset.json'), 'w'), ensure_ascii=False)


if __name__ == '__main__':
    main()
