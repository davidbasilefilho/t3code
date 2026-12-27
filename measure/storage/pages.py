# pages.py <db> <wal copy>: which tables and indexes each commit in the WAL wrote.
import sys,struct,sqlite3,collections
w=open(sys.argv[2],'rb').read(); c=sqlite3.connect(sys.argv[1])
owner=dict(c.execute("select pageno,name from dbstat"))
ps=struct.unpack('>I',w[8:12])[0]; salt=w[16:24]; o=32; n=0; cur=[]; cnt=collections.Counter(); bt=collections.Counter()
while o+24+ps<=len(w):
    pg,com=struct.unpack('>II',w[o:o+8])
    if w[o+8:o+16]!=salt: break
    cur.append(owner.get(pg,'?/free' if pg!=1 else 'header'))
    if com:
        n+=1
        for k in cur: cnt[k]+=1
        for k in set(cur): bt[k]+=1
        cur=[]
    o+=24+ps
t=sum(cnt.values()); print('commits',n,'pages',t,'per commit',round(t/n,1))
for k,v in cnt.most_common(int(sys.argv[3]) if len(sys.argv)>3 else 45): print(f"{v/n:6.2f} {100*v/t:5.1f}%  in {100*bt[k]/n:3.0f}% of commits  {k}")
