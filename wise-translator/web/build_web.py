# Dựng app/index.html (bản web Wise-Translator, chạy bằng máy chủ riêng) từ src.html trong thư mục này.
# Ảnh (logo, ảnh tác giả, QR) nằm sẵn ở assets.json nên không cần thư mục nào khác.
# Chạy: python3 build_web.py [URL máy chủ] [file ra]
import sys, os, json
D = os.path.dirname(os.path.abspath(__file__))
API = sys.argv[1] if len(sys.argv) > 1 else 'https://game-hoc-vietwise.hongple99.workers.dev'
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.join(D, '..', 'app', 'index.html')
s = open(os.path.join(D, 'src.html'), encoding='utf-8').read()
def rep(a, b):
    global s
    assert s.count(a) > 0, ('missing', a[:60])
    s = s.replace(a, b)
rep('<link rel="icon" href="__ICON__">\n', '')
rep('<link rel="apple-touch-icon" href="__ICON__">\n', '')
rep("var LIC_PUB=__LICPUB__;", "var LIC_PUB={};")
rep("importKey('jwk',LIC_PUB,", "importKey('jwk',window.WT_PUB||LIC_PUB,")
rep("var PUB=__LICPUB__;", "var PUB={};")
rep("A.jwk.x===PUB.x&&A.jwk.y===PUB.y", "A.jwk.x===(window.WT_PUB||{}).x&&A.jwk.y===(window.WT_PUB||{}).y")
rep("await col().doc('wt_key').set({jwk:A.jwk,ts:Date.now()});", "await col().doc('wt_key').set({jwk:A.jwk,ts:Date.now()});if(window.WT_WEB&&window.WT_WEB.setPub)await window.WT_WEB.setPub(A.jwk);")
rep("APP='https://claude.ai/artifact/GDddFDpKHZE5NQxZBtgnij'", "APP=location.origin+location.pathname")
rep("https://claude.ai/artifact/GDddFDpKHZE5NQxZBtgnij", "'+window.WT_LINK+'")
rep(" function go(){sp.textContent='Đang lưu '", " function go(){if(window.WT_WEB){sp.textContent='Bạn lưu file '+doc.code+' về máy trước khi xoá nhé. Việc xoá không hoàn tác được.';buttons(false,'');return}sp.textContent='Đang lưu '")
rep("var rt=ibtn('mini','download','Thử lưu Drive lại');rt.onclick=function(){go()};row.appendChild(rt)}", "if(!window.WT_WEB){var rt=ibtn('mini','download','Thử lưu Drive lại');rt.onclick=function(){go()};row.appendChild(rt)}}")
rep("saved?'Xoá hẳn '+doc.code:'Vẫn xoá, không lưu Drive'", "saved||window.WT_WEB?'Xoá hẳn '+doc.code:'Vẫn xoá, không lưu Drive'")
rep("var go=function(r){if(!r.t0)r=licSave({t0:Date.now()});", "var go=function(r){if(window.WT_T0&&r.t0!==window.WT_T0)r=licSave({t0:window.WT_T0});else if(!r.t0)r=licSave({t0:Date.now()});")
for k, v in json.load(open(os.path.join(D, 'assets.json'))).items():
    rep(k, v)
assert '__LICPUB__' not in s and '__ICON__' not in s
shim = open(os.path.join(D, 'wt-web.js'), encoding='utf-8').read()
head = '''<!doctype html><html lang="vi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#1530D0">
<link rel="icon" href="../favicon-64.png"><link rel="apple-touch-icon" href="../apple-touch-icon.png">
<link rel="manifest" href="manifest.webmanifest">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Wise-Translator">
<style>*,*::before,*::after{box-sizing:border-box}html,body{margin:0;padding:0}</style>
<script>window.WT_API_DEFAULT=%s;</script>
<script>%s</script>
</head><body>
''' % (json.dumps(API), shim.replace('</script', '<\\/script'))
open(OUT, 'w', encoding='utf-8').write(head + s + '\n</body></html>\n')
print('ok', OUT, len(head + s))
