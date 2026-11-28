# Tach data:...;base64 lon ra tep rieng (dung chung, khu trung theo noi dung)
import re,sys,os,hashlib,base64,zipfile,shutil,json
OUT=sys.argv[1]           # thu muc site
TEP=os.path.join(OUT,'tep'); os.makedirs(TEP,exist_ok=True)
EXT={'audio/mpeg':'mp3','audio/mp3':'mp3','audio/wav':'wav','audio/ogg':'ogg','image/png':'png','image/jpeg':'jpg','image/jpg':'jpg','image/webp':'webp','image/gif':'gif','image/svg+xml':'svg','font/woff2':'woff2','font/woff':'woff','font/ttf':'ttf','application/font-woff2':'woff2','application/x-font-woff':'woff','application/font-woff':'woff','font/otf':'otf','application/octet-stream':'bin','video/mp4':'mp4','model/gltf-binary':'glb','audio/mp4':'m4a','audio/x-m4a':'m4a','audio/webm':'webm'}
RX=re.compile(r'data:([a-zA-Z0-9.+/-]+);base64,([A-Za-z0-9+/=]{3000,})')
def tach(html,rel):
    stat={'n':0,'bytes':0}
    def rep(m):
        mime=m.group(1).lower(); b=m.group(2)
        try: raw=base64.b64decode(b+'='*(-len(b)%4))
        except Exception: return m.group(0)
        h=hashlib.sha1(raw).hexdigest()[:16]; ext=EXT.get(mime,'bin')
        fn=f'{h}.{ext}'; p=os.path.join(TEP,fn)
        if not os.path.exists(p): open(p,'wb').write(raw)
        stat['n']+=1; stat['bytes']+=len(b)
        return rel+'tep/'+fn
    out=RX.sub(rep,html)
    left=len(re.findall(r'base64,[A-Za-z0-9+/\\]{3000}',out))
    return out,stat,left
def lam(src,slug):
    dst=os.path.join(OUT,'g',slug); 
    if os.path.exists(dst): shutil.rmtree(dst)
    os.makedirs(dst)
    if src.endswith('.zip'):
        z=zipfile.ZipFile(src)
        for i in z.infolist():
            if i.is_dir(): continue
            n=i.filename
            if n.lower().endswith(('.xsd','.dtd')) or n=='imsmanifest.xml': continue
            p=os.path.join(dst,n); os.makedirs(os.path.dirname(p),exist_ok=True)
            open(p,'wb').write(z.read(i))
    elif os.path.isdir(src):
        shutil.copytree(src,dst,dirs_exist_ok=True)
    else:
        shutil.copy(src,os.path.join(dst,'index.html'))
    res=[]
    for root,_,fs in os.walk(dst):
        for f in fs:
            if f.endswith(('.html','.htm','.js','.css')):
                p=os.path.join(root,f)
                depth=os.path.relpath(p,OUT).count('/')
                t=open(p,encoding='utf-8',errors='surrogateescape').read()
                if 'base64,' not in t: continue
                t2,st,left=tach(t,'../'*depth)
                open(p,'w',encoding='utf-8',errors='surrogateescape').write(t2)
                res.append((os.path.relpath(p,dst),st['n'],st['bytes']//1000,left))
    return res
if __name__=='__main__':
    for line in open(sys.argv[2]):
        line=line.strip()
        if not line or line.startswith('#'): continue
        slug,src=line.split('\t')[:2]
        print(slug,lam(src,slug),flush=True)
