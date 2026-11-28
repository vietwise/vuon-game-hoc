import re,glob,sys
RX=re.compile(r'try\{var p=c\.decodeAudioData\(b64\(s\),function\(x\)\{cb\(x\);\},function\(\)\{\}\);if\(p&&p\.catch\)p\.catch\(function\(\)\{\}\);\}catch\(e\)\{\}')
NEW="try{(/^data:/.test(s)?Promise.resolve().then(function(){return b64(s);}):fetch(s).then(function(r){return r.arrayBuffer();})).then(function(ab){var p=c.decodeAudioData(ab,function(x){cb(x);},function(){});if(p&&p.catch)p.catch(function(){});}).catch(function(){});}catch(e){}"
n=0
for f in glob.glob(sys.argv[1]+'/g/*/index.html'):
    t=open(f,encoding='utf-8').read()
    t2,k=RX.subn(lambda m:NEW,t)
    if k: open(f,'w',encoding='utf-8').write(t2); n+=k
print('patched',n)
