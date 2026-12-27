import sqlite3,json,sys,datetime as D,collections
c=sqlite3.connect(sys.argv[1]); f=lambda s:D.datetime.fromisoformat(s.replace('Z','+00:00')).timestamp()
pend={};wait=[];calls={}
for sq,at,p in c.execute("select sequence,occurred_at,payload_json from orchestration_events where event_type='turn-item.updated' order by sequence"):
    p=json.loads(p);i=p['id'];t=p['type']
    if t=='user_message':
        if p.get('status')=='pending': pend.setdefault(i,(f(at),p))
        elif p.get('status')=='completed' and i in pend:
            a,q=pend.pop(i)
            if q.get('createdBy')=='user': wait.append((f(at)-a,a,f(at),p['threadId'],p.get('inputIntent') or q.get('inputIntent')))
    elif t in('command_execution','dynamic_tool','subagent','web_search','file_change') and p.get('startedAt'):
        calls[i]=(p['threadId'],f(p['startedAt']),f(p['completedAt']) if p.get('completedAt') else 9e18,t,p.get('toolName') or '',p.get('parentItemId'))
by=collections.defaultdict(list)
for v in calls.values(): by[v[0]].append(v)
print('n',len(wait),'intents',collections.Counter(w[4] for w in wait))
r=collections.Counter()
for w,a,b,th,_ in wait:
    if w<=10: continue
    # calls running when the message came and still running shortly before it was read
    run=[x for x in by[th] if x[1]<=b-0.5 and x[2]>=a and x[3]!='subagent' and not x[5]]
    cover=sum(max(0,min(x[2],b)-max(x[1],a)) for x in run if x[3]!='dynamic_tool')
    r['command' if any(x[3]=='command_execution' and min(x[2],b)-max(x[1],a)>w*.5 for x in run) else 'other tool' if any(min(x[2],b)-max(x[1],a)>w*.5 for x in run) else 'model thinking or writing']+=1
print('over 10 s, by what filled most of the wait',dict(r))
for w,a,b,th,_ in sorted(wait,reverse=True)[:6]:
    run=[x for x in by[th] if x[1]<b and x[2]>a]
    print(round(w),'s:',[(x[3],x[4][-20:],round(min(x[2],b)-max(x[1],a))) for x in run][:6])
