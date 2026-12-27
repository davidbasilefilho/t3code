import os,sys,time
f=sys.argv[1]
while True:
    for x in ('','-wal'):
        try:
            d=os.open(f+x,os.O_RDONLY); os.posix_fadvise(d,0,0,os.POSIX_FADV_DONTNEED); os.close(d)
        except OSError: pass
    time.sleep(0.5)
