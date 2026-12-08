import rdata, sys, json, csv
from collections import OrderedDict
from rdata.parser import RObjectType as T
rda, csvp, out = sys.argv[1:4]
def tagname(t):
    if t.info.type==T.REF: t=t.referenced_object
    return t.value.value.decode()
def attrs(o):
    d={}; a=o.attributes
    while a is not None and a.info.type==T.LIST:
        d[tagname(a.tag)]=a.value[0]; a=a.value[1]
    return d
def strs(v): return [x.value.decode() if x.value is not None else None for x in v.value]
car=rdata.parser.parse_file(rda).object.value[0]
names=strs(attrs(car)['names']); col=lambda n: car.value[names.index(n)]
pc4=[int(x) for x in col('pc4').value]; area=strs(col('areaname')); city=strs(col('city')); big=strs(col('biggest_20cities'))
geom=col('geometry').value
def ring(m):
    n=attrs(m)['dim'].value[0]; v=m.value
    pts=[[round(float(v[i]),4),round(float(v[i+n]),4)] for i in range(n)]
    dd=[pts[0]]
    for q in pts[1:]:
        if q!=dd[-1]: dd.append(q)
    return dd if len(dd)>=4 else None
def mpoly(g):
    cls=strs(attrs(g)['class'])[1]
    polys=[g] if cls=='POLYGON' else list(g.value)
    res=[]
    for p in polys:
        rings=[r for r in (ring(m) for m in p.value) if r]
        if rings: res.append(rings)
    return res
green={}
with open(csvp, newline='', encoding='utf-8-sig') as f:
    for r in csv.DictReader(f, delimiter=';'):
        f2=lambda k: float(r[k].replace(',','.'))
        green[int(r['Postcode'])]=(f2('PercentageTrees'),f2('PercentageBushes'),f2('PercentageGrass'))
feats=OrderedDict()
for i,code in enumerate(pc4):
    polys=mpoly(geom[i])
    if code in feats: feats[code]['geometry']['coordinates']+=polys; continue
    nm=area[i] or ''
    nm=nm[5:] if nm.startswith(str(code)) else nm
    feats[code]={'type':'Feature','properties':{'pc4':code,'name':nm,'city':city[i],'big':big[i]=='yes'},
                 'geometry':{'type':'MultiPolygon','coordinates':polys}}
matched=0
for code,ft in feats.items():
    if code in green:
        t,b,g=green[code]; ft['properties'].update(t=t,b=b,g=g); matched+=1
missing=[c for c in green if c not in feats]
print('shapes',len(feats),'csv',len(green),'matched',matched,'csv without shape',len(missing),missing[:20])
json.dump({'type':'FeatureCollection','features':list(feats.values())},open(out,'w'),separators=(',',':'))
