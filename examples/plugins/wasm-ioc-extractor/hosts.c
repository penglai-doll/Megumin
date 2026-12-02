/* Standalone guest for the MEGUMIN JSON ABI. Arguments contain one UTF-8 text field. */
typedef unsigned int u32;
typedef unsigned long long u64;
static unsigned char input[1048576];
static char result[65536];
static int host_byte(unsigned char c) {
    return (c>='a' && c<='z') || (c>='A' && c<='Z') || (c>='0' && c<='9') || c=='.' || c=='-';
}
__attribute__((export_name("alloc"))) u32 alloc(u32 size) { return size<=sizeof input?(u32)(unsigned long)input:0; }
static int prefix(const unsigned char *p,u32 left,const char *word) {
    while (*word) {if (!left-- || *p++!=(unsigned char)*word++)return 0;} return 1;
}
__attribute__((export_name("invoke"))) u64 invoke(u32 addr,u32 len) {
    const unsigned char *s=(const unsigned char *)(unsigned long)addr;
    const char *header="{\"hosts\":[";
    u32 out=0, matches=0;
    while(*header)result[out++]=*header++;
    for(u32 i=0;i<len;i++){
        u32 step=prefix(s+i,len-i,"https://")?8:prefix(s+i,len-i,"http://")?7:0;
        if(!step)continue;
        u32 start=i+step,end=start;while(end<len && host_byte(s[end]))end++;
        if(end==start || end-start>253 || out+end-start+5>sizeof result)continue;
        if(matches++)result[out++]=',';
        result[out++]='"';for(u32 j=start;j<end;j++)result[out++]=(char)s[j];result[out++]='"';i=end-1;
    }
    result[out++]=']';result[out++]='}';
    return ((u64)(unsigned long)result<<32)|out;
}
