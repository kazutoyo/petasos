import subprocess,re,json,time,sys
D=2.625
def adb(*a): return subprocess.run(['simlock','adb','-s','emulator-5586',*a],capture_output=True,text=True).stdout
def tree():
    x=adb('exec-out','uiautomator','dump','/dev/tty'); o=[]
    for m in re.finditer(r'<node ([^>]*)>',x):
        a=dict(re.findall(r'([\w-]+)="([^"]*)"',m[1])); b=list(map(int,re.findall(r'-?\d+',a['bounds'])))
        o.append((a.get('resource-id',''),a.get('text',''),[round(b[0]/D,1),round(b[1]/D,1),round((b[2]-b[0])/D,1),round((b[3]-b[1])/D,1)]))
    return o
def f(t,id=None,text=None): return next((n for n in t if (id and n[0]==id) or (text and n[1]==text)),None)
def tapxy(x,y): adb('shell','input','tap',str(round(x*D)),str(round(y*D)))
def tap(n): r=n[2]; tapxy(r[0]+r[2]/2,r[1]+r[3]/2)
def wait(t=8,**k):
    e=time.time()+t
    while time.time()<e:
        T=tree(); n=f(T,**k)
        if n: return n,T
    raise SystemExit(f'TIMEOUT {k}: '+str([x for x in tree() if x[0] or x[1]])[:1500])
R={}; ids=lambda T:{n[0]:n[2] for n in T if n[0] and ':' not in n[0]}; txt=lambda T:{n[1]:n[2] for n in T if n[1]}
T=tree()
if f(T,text='Continue'): tap(f(T,text='Continue')); time.sleep(1); adb('shell','input','keyevent','4'); time.sleep(1)
_,T=wait(text='Sign in'); R['login_frames']=ids(T); R['login_text']=txt(T)
t0=time.time()
tap(f(T,id='login')); R['disabled_tap']='Log in' if f(tree(),text='Log in') else 'changed'
tap(f(T,id='email')); adb('shell','input','text','me@example.com')
T2=tree(); R['email_value']=f(T2,id='email')[1]
tap(f(T2,id='password')); adb('shell','input','text','hunter2')
adb('shell','input','keyevent','111'); time.sleep(.4)
T3=tree(); row=json.loads(sys.argv[1])  # row centre predicted by the headless run
tap(f(T3,id='login')); s=time.time(); time.sleep(1.2); tapxy(*row); R['covered_tap_after_s']=round(time.time()-s,2)
_,T=wait(id='cart'); R['home_frames']=ids(T); R['covered_tap']='blocked' if not f(T,id='add') else 'opened'; R['toast_present']=bool(f(T,id='toast'))
while f(tree(),id='toast'): pass
T=tree(); tap(f(T,id='row-0')); _,T=wait(text='Ready'); R['detail_frames']=ids(T); R['detail_text']=txt(T)
tap(f(T,id='add')); tap(f(T,id='close')); wait(text='Cart: 1'); R['cart1']=True
n=0
while n<90:
    adb('shell','input','swipe','540','2000','540','500','150'); n+=1
    if n%3==0:
        T=tree(); rows=[int(x[0][4:]) for x in T if x[0].startswith('row-')]
        if 300 in rows: break
        if rows and min(rows)>300: 
            while 300 not in rows:
                adb('shell','input','swipe','540','800','540','1800','600'); T=tree(); rows=[int(x[0][4:]) for x in T if x[0].startswith('row-')]
            break
T=tree(); r=f(T,id='row-300'); tap(r); wait(text='Item 300'); T=tree(); tap(f(T,id='add')); tap(f(T,id='close')); wait(text='Cart: 2'); R['cart2']=True
R['seconds']=round(time.time()-t0,1); json.dump(R,open('/tmp/lc/oracle/native.json','w'),indent=1); print(json.dumps(R)[:3500])
