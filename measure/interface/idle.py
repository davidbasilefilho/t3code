# idle.py [seconds]: processor time, memory and disk of each T3 Code process of the installed app, and its busiest threads.
import os,glob,sys,time
S=float(sys.argv[1]) if len(sys.argv)>1 else 60; H=os.sysconf('SC_CLK_TCK')
def name(c):
    if '--type=renderer' in c: return 'renderer'
    if '--type=gpu' in c: return 'gpu'
    if '--type=' in c: return c.split('--type=')[1].split()[0]+(' '+c.split('--utility-sub-type=')[1].split()[0] if 'sub-type' in c else '')
    return 'server' if '--require' in c or 'bin.mjs' in c else 'main'
def snap():
    r={}
    for d in glob.glob('/proc/[0-9]*'):
        try:
            c=open(d+'/cmdline').read().replace('\0',' ')
            if '/.mount_T3' not in c.split(' ')[0]: continue
            f=lambda p:(lambda s:sum(map(int,s[s.rindex(')')+2:].split()[11:13])))(open(p).read())
            t={x.split('/')[-1]:(open(x+'/comm').read().strip(),f(x+'/stat')) for x in glob.glob(d+'/task/*')}
            io=dict(l.split(': ') for l in open(d+'/io').read().splitlines())
            pss=[l for l in open(d+'/smaps_rollup') if l.startswith('Pss:')][0].split()[1]
            r[d[6:]]=(name(c),f(d+'/stat'),int(pss)//1024,int(io['write_bytes']),t,c)
        except Exception: pass
    return r
a=snap(); time.sleep(S); b=snap(); tot=0
for p,(n,c,m,w,t,cl) in sorted(b.items(),key=lambda x:-(x[1][1]-a.get(x[0],x[1])[1])):
    if p not in a: continue
    u=(c-a[p][1])/H/S*100; tot+=u
    if u<.1 and m<60: continue
    th=sorted(((x[1]-a[p][4].get(i,x)[1])/H/S*100,x[0]) for i,x in t.items())[::-1][:4]
    print(f"{n:22} {p:>7} {u:6.1f}% {m:5} MB  wrote {(w-a[p][3])/1e6:6.1f} MB  "+', '.join(f'{x[1]} {x[0]:.1f}' for x in th if x[0]>.1))
print(f'total {tot:.1f}% of one core, {sum(x[2] for x in b.values())} MB')
