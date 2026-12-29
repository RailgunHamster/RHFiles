/* Rules and previews are persisted backend jobs; this panel only submits actions. */
(() => {
    'use strict';
    const $=id=>document.getElementById(id),esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const labels={queued:'排队中',running:'后台核对中',ready:'方案已就绪',confirming:'正在提交后台',submitted:'已提交后台',cancelled:'已取消',failed:'未完成',completed:'已完成',partial:'部分完成'};
    const active=p=>['queued','running','confirming'].includes(p?.status);
    let config,controller,visible=false,generation=0,timer,ticket=0,detailTicket=0,pane='rules',data={},plan=null,planId='',page=1,pages=1,filter='all',busy=false,dirty=false,supported=false,ignorePage=1,ignorePages=1,restoreId='',restorePage=1,restorePages=1,restoreTicket=0,pendingPlan=null;
    const pendingConfirms=new Map(),pendingRestores=new Map(),finishedRestores=new Set(),watching=new Set();
    const uuid=()=>{const a=crypto.getRandomValues(new Uint8Array(16));a[6]=(a[6]&15)|64;a[8]=(a[8]&63)|128;const h=[...a].map(v=>v.toString(16).padStart(2,'0')).join('');return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;};
    const bytes=value=>{let n=Number(value||0),i=0;while(n>=1024&&i<4){n/=1024;i++;}return n.toFixed(i?1:0)+' '+['B','KB','MB','GB','TB'][i];};
    function feedback(message='',tone='error'){$('dup-rules-error').textContent=message;$('dup-rules-error').dataset.tone=tone;}
    async function request(path,method='GET',body){
        const token=config.getToken(),session=generation,parent=path.startsWith('/folds/')?null:controller?.signal,local=new AbortController(),abort=()=>local.abort();let timedOut=false;
        parent?.addEventListener('abort',abort,{once:true});if(parent?.aborted)local.abort();const timeout=setTimeout(()=>{timedOut=true;local.abort();},15000);
        try{
            const response=await fetch(config.base+'/duplicates'+path,{method,headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:local.signal,cache:'no-store'});
            const result=await response.json();
            if(session!==generation||token!==config.getToken())throw new DOMException('Session changed','AbortError');
            if(!response.ok)throw Error(response.status===404&&!path.startsWith('/folds/')?'规则整理接口需要更新后端后启用':typeof result.detail==='string'?result.detail:response.status===422?'请检查目录路径及提交参数':'请求失败，请重试');
            return result;
        }catch(e){if(session!==generation||parent?.aborted||token!==config.getToken())throw new DOMException('Session changed','AbortError');if(timedOut)throw Error('请求超时，后台任务仍会继续；可重新打开查看，重复提交不会重复执行');throw e;}
        finally{clearTimeout(timeout);parent?.removeEventListener('abort',abort);}
    }
    function failure(e){if(e.name!=='AbortError')feedback(e.message);}
    const modes={in_place:'原地保留',archive:'统一归档',collapse:'仅合并展示'};
    let mode='in_place',loadedAccount=false,lastJobs=null,versionTicket=0,versionId='',versionRows=[];
    const outcomeLabels={queued:'等待整理',pending:'等待整理',running:'正在整理',completed:'已完成',failed:'整理失败',
        partial:'部分完成',submitted:'已提交后台',restored_partial:'已部分恢复',rejected:'未执行',restored:'已撤销',undoing:'正在撤销',attention:'需要核对',rollback:'正在回退',
        later_completed:'后续批次已处理',later_pending:'后续批次处理中',skipped:'本批跳过'};
    const batchActive=p=>['queued','running'].includes(p?.execution?.status||p?.batch_status)||p?.execution?.restoring;
    function planLabel(job){
        if(job.status!=='submitted')return labels[job.status]||job.status;
        const e=job.execution;
        if(e?.restoring)return '正在撤销';
        if(e?.restored||e?.restored_files){
            const undone=e.restored===e.total||(e.restored_files>0&&e.restored_files===job.progress?.remove);
            return undone?'已撤销':'已部分恢复';
        }
        return outcomeLabels[e?.status||job.batch_status]||(!job.batch_id&&job.progress?.ready===0?'全部跳过':'已提交后台');
    }
    function itemResult(item,job){
        if(item.result_status)return item.result_status;
        if(item.status==='skipped')return 'skipped';
        const e=job.execution;
        if(e?.restored||e?.restored_files)return 'history';
        return job.batch_status==='completed'?'completed':'submitted';
    }
    const enhanced=()=>data.video_organization===true;
    const smart=()=>enhanced()&&$('dup-rule-kind').value!=='picture';
    const canPrioritizeQuality=()=>data.quality_first_supported===true&&smart()&&mode==='in_place'&&
        $('dup-rule-kind').value==='video'&&!$('dup-exact').checked;
    const qualityFirst=()=>canPrioritizeQuality()&&$('dup-quality').checked;
    function chooseMode(next,changed=true){
        if(!Object.hasOwn(modes,next))return;
        mode=next;
        if(changed)dirty=true;
        const enabled=smart(),fold=enabled&&mode==='collapse';
        $('dup-smart').classList.toggle('hidden',!enabled);
        document.querySelectorAll('[data-organize-mode]').forEach(button=>{
            button.setAttribute('aria-pressed',String(button.dataset.organizeMode===mode));
            button.disabled=$('dup-rule-kind').value==='all'&&button.dataset.organizeMode!=='in_place';
        });
        $('dup-archive-field').classList.toggle('hidden',!enabled||mode!=='archive');
        $('dup-quality-field').classList.toggle('hidden',!canPrioritizeQuality());
        $('dup-upgrade-field').classList.toggle('hidden',!enabled||mode!=='in_place'||$('dup-exact').checked||qualityFirst());
        for(const id of ['dup-protected-field','dup-removal-field'])$(id).classList.toggle('hidden',fold);
        const optional=enabled&&$('dup-rule-kind').value==='video';
        $('dup-priority-hint').textContent=(optional?'可选，留空按画质推荐。':'必填。')+'每行一个绝对路径，越靠上越优先。';
        $('dup-strategy-note').textContent=!enabled?'生成方案不会移动文件。优先目录内的图片全部保留。':
            fold?'仅影响本账号的视频列表、截图和瀑布流。可以随时查看和展开其他版本。':
            mode==='archive'?'归档只移动源文件，压缩版和截图跟随原有记录。保护目录内的文件留在原处。':
            '同一影片会抽查 19 处画面和最多 5 段声音，可能漏掉局部差异。要避免误判，可只整理完全重复的文件。';
    }
    function rules(){
        const lines=id=>$(id).value.split(/\r?\n/).map(v=>v.trim()).filter(Boolean);
        const result={priority_paths:lines('dup-rule-priority'),protected_paths:lines('dup-rule-protected'),removal_paths:lines('dup-rule-removal')};
        if(enhanced())Object.assign(result,{
            mode:smart()?mode:null,archive_path:$('dup-archive-path').value.trim(),
            upgrade:mode==='in_place'&&!qualityFirst()&&$('dup-upgrade').checked,
            quality_first:qualityFirst(),
            exact_only:$('dup-exact').checked,auto_index:$('dup-auto-index').checked,
        });
        return result;
    }
    function fillRules(){
        const r=data.rules||{};
        for(const [id,key] of [['dup-rule-priority','priority_paths'],['dup-rule-protected','protected_paths'],['dup-rule-removal','removal_paths']])$(id).value=(r[key]||[]).join('\n');
        if(!loadedAccount){
            $('dup-rule-kind').value=enhanced()?'video':'all';
            loadedAccount=enhanced();
        }
        $('dup-archive-path').value=r.archive_path||'';
        $('dup-upgrade').checked=r.mode==='in_place'?!!r.upgrade:true;
        $('dup-exact').checked=!!r.exact_only;
        $('dup-auto-index').checked=!!r.auto_index;
        $('dup-quality').checked=!!r.quality_first;
        chooseMode(r.mode||'in_place',false);
        dirty=false;
    }
    function tierCards(job){
        const p=job.progress||{},fold=job.rules?.mode==='collapse';
        const submitted=job.status==='submitted';
        const skipNote=job.later_completed?`${job.later_completed} 组已在后续处理`:'查看跳过原因';
        return [['exact','完全重复',fold?'逐字节一致':bytes(p.exact_bytes)],['same','同一影片',fold?'分段复核通过':bytes(p.same_bytes)],
            ['skipped',submitted?'本批跳过':'需人工核对',submitted?skipNote:'保留所有版本']].map(([key,name,note])=>
            `<button type="button" data-tier="${key}" data-tier-plan="${esc(job.id)}" class="dup-tier dup-tier-${key}"><span>${name}</span><strong>${p[key]||0}<small> 组</small></strong><small>${note}</small></button>`).join('');
    }
    let undoPage=1,undoTicket=0;
    async function loadArrangements(target=undoPage){
        if(!enhanced())return;
        const current=++undoTicket;
        try{
            const value=await request('/arrangements?page='+Math.max(1,target));
            if(current!==undoTicket)return;
            undoPage=value.page;
            $('dup-reversible').innerHTML=value.items.map(item=>{
                const date=new Date(item.created_at).toLocaleString('zh-CN');
                const label=item.pending?'继续恢复':'撤销本批整理';
                return `<button type="button" class="dup-restore-record" data-undo-plan="${esc(item.batch_id)}"><strong>${esc(modes[item.mode])} · ${esc(item.groups)} 组 · ${esc(date)}</strong><span>${label} ↗</span></button>`;
            }).join('')||'<p class="dup-rule-note">暂无可撤销的视频整理批次。</p>';
            $('dup-undo-nav').classList.toggle('hidden',value.pages<=1);
            $('dup-undo-page').textContent=undoPage+' / '+value.pages;
            $('dup-undo-prev').disabled=undoPage<=1;
            $('dup-undo-next').disabled=undoPage>=value.pages;
        }catch(e){if(current===undoTicket)failure(e);}
    }
    function overview(){
        const latest=data.plans?.find(p=>p.rules?.mode&&['ready','submitted'].includes(p.status));
        $('dup-overview').classList.toggle('hidden',!latest);
        $('dup-overview').innerHTML=latest?`<p>${latest.status==='ready'?'最新待确认方案':esc(planLabel(latest))} · ${esc(modes[latest.rules.mode])} · ${esc(new Date(latest.created_at).toLocaleString('zh-CN'))}</p>`+tierCards(latest):'';
        $('dup-legacy-undo').innerHTML=(data.plans||[]).filter(job=>!job.rules?.mode&&job.batch_id&&job.status==='submitted'&&!['running','queued'].includes(job.batch_status))
            .map(job=>`<button type="button" class="dup-restore-record" data-undo-plan="${esc(job.batch_id)}"><strong>${esc(modes[job.rules?.mode]||'目录整理')} · ${esc(new Date(job.created_at).toLocaleString('zh-CN'))}</strong><span>撤销本批整理 ↗</span></button>`).join('');
    }
    async function filterTier(button){
        filter=button.dataset.tier;planId=button.dataset.tierPlan;page=1;
        $('dup-plan-filter').value=filter;
        if(!$('dup-rules-dialog').open)await open('plan');else await loadPlan(planId,1);
        $('dup-plan-history').value=planId;
    }
    function controls(){
        $('dup-rule-save').disabled=busy||!supported;
        for(const el of $('dup-plan-filter').options)if(['exact','same'].includes(el.value))el.hidden=!enhanced();$('dup-rule-generate').disabled=busy||!supported||(data.plans||[]).some(active);
        const tier=['exact','same'].includes(filter)?filter:'ready';
        const count=filter==='skipped'?0:plan?.progress?.[tier]||0;
        $('dup-plan-confirm').disabled=busy||plan?.status!=='ready'||plan.id!==planId||!count||!!(plan.rules?.mode&&!enhanced());
        $('dup-plan-confirm').textContent=plan?.status==='submitted'?planLabel(plan):`确认${tier==='exact'?'完全重复':tier==='same'?'同一影片':'整理'} ${count} 组`;
        $('dup-plan-cancel').closest('footer').classList.toggle('hidden',plan?.status==='submitted');
        $('dup-plan-filter').querySelector('[value="ready"]').textContent=plan?.status==='submitted'?'本批提交':'推荐处理';
        $('dup-plan-cancel').disabled=busy||!plan||['confirming','submitted','cancelled','failed'].includes(plan.status);
        $('dup-plan-prev').disabled=page<=1||busy;$('dup-plan-next').disabled=page>=pages||busy;
    }
    function renderHistory(){
        overview();
        $('dup-plan-history').innerHTML=(data.plans||[]).map(p=>`<option value="${esc(p.id)}" ${p.id===planId?'selected':''}>${esc(planLabel(p))}${p.status==='submitted'?' · '+esc(p.execution?.total??p.progress?.ready??0)+' 组':''} · ${esc(new Date(p.created_at).toLocaleString('zh-CN'))}</option>`).join('')||'<option value="">尚无方案</option>';
        $('dup-restore-history').innerHTML=(data.restores||[]).map(r=>`<button type="button" class="dup-restore-record" data-restore-id="${esc(r.id)}"><strong>${esc(labels[r.status]||r.status)} · 批次恢复</strong><span>已恢复 ${r.done} / ${r.total}${r.failed?' · 未完成 '+r.failed:''}</span></button>`).join('')||'<p class="dup-rule-note">尚无批次恢复记录。</p>';
        const current=(data.plans||[]).find(active),restore=(data.restores||[]).find(active);
        const latest=data.plans?.[0],e=latest?.execution;
        const recent=latest?.status==='submitted'&&latest.batch_status?`最近批次 · ${planLabel(latest)} · ${e?e.done+' / '+e.total:latest.progress?.ready||0} 组${e?.failed?' · '+e.failed+' 组未完成':''}`:'';
        $('dup-rules-summary').textContent=!supported?'更新服务后可启用目录规则、方案预览与批次恢复。':current?`${labels[current.status]} · 已核对 ${current.progress?.done||0} 组${current.progress?.current?' · '+current.progress.current:''}`:restore?`后台正在恢复 ${restore.done} / ${restore.total} 项`:recent|| (enhanced()?'视频可原地保留、统一归档或仅合并展示，先预览再确认。':'先预览，再确认。暂存项的收藏会转到保留项。');
        controls();
    }
    function mergeMembers(incoming,previous){if(previous?.members?.length>incoming.members.length){const current=new Map(incoming.members.map(m=>[m.key,m]));incoming.members=previous.members.map(m=>current.get(m.key)||m);incoming.member_page=previous.member_page;}return incoming;}
    function resultSummary(job){
        const p=job.progress||{},e=job.execution,fold=job.rules?.mode==='collapse';
        const state=e?.status||job.batch_status;
        const all=state==='completed'&&!e?.restored&&!e?.restored_files&&!e?.restoring&&!e?.failed;
        const count=e?.total??p.ready??0;
        const stats=all?[[count,'已完成组'],[p.keep,fold?'展示版本':'保留文件'],[fold?p.hidden:p.remove,fold?'已折叠':'已暂存文件']]:
            e?[[Math.max(0,e.done-e.failed),'成功组'],[Math.max(0,e.total-e.done),'未结束组'],[e.failed,'未成功组']]:[[count,'本批提交组']];
        stats.push([p.skipped,'本批跳过组']);
        let note=all?(fold?'已合并展示，文件仍在原处。':`已移入回收站 ${bytes(p.bytes)}，保留 30 天后清理。`):
            e?`本批共 ${count} 组，已结束 ${e.done} 组。`:'请在批量记录中核对执行结果。';
        if(e?.restored)note+=` 已撤销 ${e.restored} 组。`;
        if(e?.restored_files)note+=` 已恢复 ${e.restored_files} 个文件。`;
        if(job.later_completed)note+=` 本批跳过的分组中，${job.later_completed} 组已由后续批次处理，剩余 ${Math.max(0,p.skipped-job.later_completed)} 组。`;
        const percent=count&&e?Math.min(100,100*e.done/count):0;
        return `<div class="dup-plan-phase" data-outcome="${all?'completed':'history'}"><strong>${esc(modes[job.rules?.mode]||'目录整理')}${job.rules?.quality_first?' · 画质优选':''} · ${esc(planLabel(job))}</strong>
            <span>${e?esc(e.done)+' / '+esc(count)+' 组':'历史记录'}</span></div>
            ${batchActive(job)&&e&&!e.restoring?`<progress class="dup-execution-progress" value="${percent}" max="100" aria-label="批次整理进度"></progress>`:''}
            <div class="dup-plan-stats">${stats.map(([n,label])=>`<div><b>${esc(n??0)}</b><span>${label}</span></div>`).join('')}</div>
            ${job.rules?.mode?'<div class="dup-tier-grid">'+tierCards(job)+'</div>':''}<p>${esc(note)}</p>`;
    }
    function qualityNote(item,member){
        const pairs=item.action?.quality_pairs,q=member.quality;
        if(!pairs||!q)return '';
        const targets=[...new Set(Object.values(pairs))];
        const index=targets.indexOf(pairs[member.key]||member.key);
        const group=index<0?'单独保留':('匹配组 '+(index+1));
        const codec=({hevc:'H.265',h264:'H.264'})[q.codec]||q.codec;
        const specs=[group,codec,q.fps+' fps',Math.round(q.bitrate/1000)+' kbps',member.replaced?'已替换':''].filter(Boolean);
        return '<small>'+esc(specs.join(' · '))+'</small>';
    }
    function renderPlan(){
        const p=plan?.progress||{},kind=plan?.rules?.mode,fold=kind==='collapse',live=plan?.status==='ready',submitted=plan?.status==='submitted';
        const tier=['exact','same'].includes(filter)?filter:'';
        const estimate=tier?p[tier+'_bytes']:p.bytes;
        const note=fold?'仅影响你的浏览列表，不移动文件，不释放空间。':
            `${tier?'本类':''}预计可节省 ${bytes(estimate)}。移入回收站后仍占用空间，30 天后清理。${!tier&&p.upgrades?'高清升级 '+p.upgrades+' 组。':''}${!tier&&p.archives?'统一归档 '+p.archives+' 组。':''}`;
        const description=live?(filter==='skipped'?'这些分组保留全部文件。':tier?'仅提交本类的全部页。其他类别保留，可另行生成方案。':'确认后执行全部推荐组，包括其他页。'):
            '后台生成方案，关闭面板或刷新网页不会取消。确认前不会移动文件。';
        const sampling=live&&p.same&&filter!=='exact'&&filter!=='skipped'&&!fold?'“同一影片”通过分段抽查，仍可能存在局部差异。':'';
        $('dup-plan-summary').innerHTML=!plan?'<p>先设置规则，生成整理方案。</p>':submitted?resultSummary(plan):`
            <div class="dup-plan-phase"><strong>${esc(modes[kind]||'目录整理')}${plan.rules?.quality_first?' · 画质优选':''} · ${esc(labels[plan.status]||plan.status)}</strong><span>${esc(p.current||p.error||'已核对 '+(p.done||0)+' 组')}</span></div>
            <div class="dup-plan-stats"><div><b>${p.ready||0}</b><span>推荐处理组</span></div><div><b>${p.keep||0}</b><span>${fold?'展示版本':'保留文件'}</span></div><div><b>${fold?p.hidden||0:p.remove||0}</b><span>${fold?'折叠版本':'待暂存文件'}</span></div><div><b>${p.skipped||0}</b><span>已跳过组</span></div></div>
            ${kind&&live?'<div class="dup-tier-grid">'+tierCards(plan)+'</div>':''}
            <p>${live&&filter!=='skipped'?note:''}${esc(description)}${sampling}</p>`;
        $('dup-plan-items').innerHTML=(plan?.items||[]).map(item=>{
            const ready=item.status==='ready',a=item.action||{},collapse=a.mode==='collapse';
            const result=submitted?itemResult(item,plan):null;
            const done=result==='completed',later=result==='later_completed'||result==='later_pending';
            const label=outcomeLabels[result]||'历史记录';
            const counts=collapse?`展示 1 项 · 折叠 ${item.hidden_count} 项`:`保留 ${item.keep_count} 项 · ${done?'已暂存':'暂存'} ${item.remove_count} 项`;
            const summary=submitted?(done?label+' · '+counts:label):ready?counts:'已跳过';
            return `<article class="dup-plan-item" data-plan-status="${esc(result||item.status)}"><header><div><strong>${esc(summary)}</strong><p>${later?'原跳过原因 · ':submitted&&ready?'原方案 · ':''}${esc(item.reason)}</p>
                ${a.destination?`<p class="dup-destination">${submitted&&!done?'原定位置':a.upgrade?'升级到':'归档到'} <b>${esc(a.destination)}</b></p>`:''}</div>
                ${live&&ready?`<button type="button" class="dup-cancel-choice" data-plan-skip="${esc(item.group_id)}">跳过本组</button>`:''}</header>
                <div class="dup-plan-members">${item.members.map(m=>{
                    const kept=item.keeper_keys.includes(m.key);
                    const locked=collapse?kept:m.protected||m.required;
                    const transfer=live&&ready&&!collapse&&!kept&&m.favorite&&(m.transferable||m.upgrade_source);
                    const caption=submitted?(done?(collapse?(kept?'已展示':'已折叠'):(kept?'已保留':'已暂存')):later?'本批跳过':label):
                        !ready?'不处理':collapse?kept?'✓ 展示':'改为展示':m.upgrade_source?'旧版暂存':m.destination?a.upgrade?'高清保留':'移至归档':kept?'✓ 保留':'待暂存';
                    return `<div class="dup-plan-member${kept?' is-kept':''}">
                        <button type="button" class="dup-plan-preview" data-image-preview data-browse-type="${esc(m.media_type)}" data-browse-id="${esc(m.id)}" data-browse-name="${esc(m.filename)}"${m.media_type==='video'?' data-browse-linked':''} data-preview-title="${esc(m.filename)}" aria-label="放大预览 ${esc(m.filename)}"><img data-dup-preview="${esc(m.preview_url)}" alt="${esc(m.filename)}" loading="lazy" decoding="async"></button>
                        <div><strong title="${esc(m.filename)}">${esc(m.filename)}</strong><small title="${esc(m.source_path)}">${esc(m.source_path)}</small>${qualityNote(item,m)}<span>${esc([m.resolution,bytes(m.size),submitted?'':transfer?'★ 收藏转至保留项':m.favorite?'已收藏':m.protected?'保护项':''].filter(Boolean).join(' · '))}</span></div>
                        <button type="button" class="dup-plan-keep" data-plan-toggle="${esc(m.key)}" data-plan-group="${esc(item.group_id)}" aria-pressed="${kept}" ${busy||!live||!ready||locked?'disabled':''}>${caption}</button></div>`;
                }).join('')}</div>
                ${item.members.length<item.member_count?`<button type="button" class="dup-more" data-plan-more="${esc(item.group_id)}">查看更多文件（${item.members.length} / ${item.member_count}）</button>`:''}</article>`;
        }).join('')||(plan&&!active(plan)?'<p class="dup-rule-note">当前筛选下没有分组。</p>':'');
        $('dup-plan-page').textContent=`${page} / ${pages}`;controls();window.RHDuplicates?.loadPreviews();
    }
    async function loadPlan(id=planId,newPage=page){
        if(!id){plan=null;renderPlan();return;}
        const current=++detailTicket,previous=plan;planId=id;$('dup-plan-confirm').disabled=true;
        try{const value=await request('/plans/'+id+'?page='+newPage+'&status='+filter);if(current!==detailTicket)return;
            if(previous?.id===id)for(const item of value.items){const old=previous.items?.find(i=>i.group_id===item.group_id);mergeMembers(item,old);}
            const history=data.plans?.find(p=>p.id===id);
            if(!value.batch_status&&history?.batch_id===value.batch_id&&history?.batch_status)value.batch_status=history.batch_status;
            plan=value;page=value.page;pages=value.pages;renderPlan();
        }catch(e){failure(e);}
    }
    async function refresh(){
        if((!visible&&!watching.size)||document.hidden)return;clearTimeout(timer);const current=++ticket;
        try{const value=await request('/rules');if(current!==ticket)return;data=value;supported=!!value.rules;
            const jobs=[...(value.plans||[]),...(value.restores||[])];
            for(const id of watching)if(!jobs.some(job=>job.id===id)){watching.delete(id);config.changed?.();}
            for(const job of jobs){
                if(!watching.has(job.id)||active(job)||['running','queued'].includes(job.batch_status))continue;
                watching.delete(job.id);
                if(job.batch_id&&job.status!=='submitted')finishedRestores.add(job.id);
                config.changed?.();
                if(visible)window.RHDuplicates?.reloadGroups();
            }
            if(!planId)planId=value.plans?.[0]?.id||'';renderHistory();
            if($('dup-rules-dialog').open&&!busy){if(pane==='plan')await loadPlan();if(pane==='restores'){await loadArrangements();if(restoreId)await showRestore(restoreId);}}
        }catch(e){if($('dup-rules-dialog').open)failure(e);}
        finally{if(current===ticket&&(visible||watching.size))timer=setTimeout(refresh,watching.size||(data.plans||[]).some(p=>active(p)||batchActive(p))||(data.restores||[]).some(active)?2000:10000);}
    }
    async function open(tab='rules'){
        if(!visible)show();feedback();if(!$('dup-rules-dialog').open)$('dup-rules-dialog').showModal();
        await refresh();if(!dirty)fillRules();await setPane(tab);
    }
    async function setPane(tab){if(!['rules','plan','ignored','restores'].includes(tab))return;pane=tab;
        for(const name of ['rules','plan','ignored','restores'])$('dup-rule-pane-'+name).classList.toggle('hidden',name!==tab);
        document.querySelectorAll('[data-rule-tab]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.ruleTab===tab)));
        if(tab==='plan')await loadPlan();if(tab==='ignored')await ignores();if(tab==='restores'){await loadArrangements();if(restoreId)await showRestore(restoreId);}
    }
    async function save(){if(busy||!supported)return;busy=true;controls();feedback();try{const value=await request('/rules','PUT',rules());data.rules=value.rules;dirty=false;feedback('规则已保存','success');}catch(e){failure(e);}finally{busy=false;controls();}}
    async function generate(){
        if(busy||!supported)return;const body={kind:$('dup-rule-kind').value,rules:rules()};if(body.rules.mode==='archive'&&!body.rules.archive_path){feedback('请填写归档目录');return;}if((!body.rules.mode||body.kind!=='video')&&!body.rules.priority_paths.length){feedback('请至少填写一个优先保留目录');return;}
        if(!pendingPlan||JSON.stringify(pendingPlan.body)!==JSON.stringify(body))pendingPlan={body,request_id:uuid()};
        busy=true;controls();feedback();
        try{await request('/rules','PUT',body.rules);dirty=false;const value=await request('/plans','POST',{...body,request_id:pendingPlan.request_id});pendingPlan=null;planId=value.id;plan=value;page=1;filter='all';$('dup-plan-filter').value='all';await setPane('plan');}
        catch(e){failure(e);}finally{busy=false;controls();refresh();}
    }
    async function edit(groupId,key,skip=false){
        const item=plan?.items?.find(i=>i.group_id===groupId);if(!item||busy||plan.status!=='ready')return;
        const keys=new Set(item.keeper_keys);if(key){if(item.action?.mode==='collapse'){keys.clear();keys.add(key);}else if(keys.has(key))keys.delete(key);else keys.add(key);}
        if(!skip&&!keys.size){feedback('每组至少保留一项');return;}
        busy=true;controls();feedback();
        try{const value=await request('/plans/'+planId+'/items/'+groupId,'PUT',{keeper_keys:[...keys],skip});Object.assign(item,mergeMembers(value.item,item));plan.progress=value.plan.progress;renderPlan();}
        catch(e){failure(e);}finally{busy=false;renderPlan();}
    }
    async function more(groupId){const item=plan?.items?.find(i=>i.group_id===groupId);if(!item||busy)return;
        try{const value=await request('/plans/'+planId+'/items/'+groupId+'?page='+((item.member_page||0)+1));const keys=new Set(item.members.map(m=>m.key));item.members.push(...value.members.filter(m=>!keys.has(m.key)));item.member_page=value.member_page;renderPlan();}catch(e){failure(e);}
    }
    async function confirm(){if(busy||plan?.status!=='ready'||plan.id!==planId||$('dup-plan-confirm').disabled)return;busy=true;controls();feedback();if(!pendingConfirms.has(planId))pendingConfirms.set(planId,uuid());
        try{const value=await request('/plans/'+planId+'/confirm','POST',{request_id:pendingConfirms.get(planId),tier:['exact','same'].includes(filter)?filter:'all'});plan={...plan,...value};if(enhanced())watching.add(value.id);renderPlan();window.RHDuplicates?.refresh();}
        catch(e){failure(e);}finally{busy=false;controls();refresh();}
    }
    async function cancel(){if(!plan||busy)return;busy=true;controls();try{plan={...plan,...await request('/plans/'+planId,'DELETE')};renderPlan();}catch(e){failure(e);}finally{busy=false;controls();refresh();}}
    async function ignores(delta=0){ignorePage=Math.max(1,ignorePage+delta);
        try{const value=await request('/ignores?page='+ignorePage);ignorePages=value.pages;$('dup-ignore-items').innerHTML=value.items.map(i=>`<article class="dup-ignore-record"><div><strong>${esc(i.label)}</strong><small>${esc(new Date(i.created_at).toLocaleString('zh-CN'))}</small></div><button type="button" class="btn btn-secondary" data-rule-unignore="${esc(i.signature)}">取消忽略</button></article>`).join('')||'<p class="dup-rule-note">尚无已忽略分组。</p>';$('dup-ignore-page').textContent=ignorePage+' / '+ignorePages;$('dup-ignore-prev').disabled=ignorePage<=1;$('dup-ignore-next').disabled=ignorePage>=ignorePages;}
        catch(e){failure(e);}
    }
    async function unignore(signature){try{await request('/ignores/'+signature,'DELETE');await ignores();window.RHDuplicates?.reloadGroups();refresh();}catch(e){failure(e);}}
    async function restoreBatch(batchId){
        if(!batchId||busy)return;busy=true;if(!pendingRestores.has(batchId))pendingRestores.set(batchId,uuid());
        try{const value=await request('/review-batches/'+batchId+'/restore','POST',{request_id:pendingRestores.get(batchId)});restoreId=value.id;restorePage=1;if(enhanced())watching.add(value.id);pendingRestores.delete(batchId);$('dup-review-dialog').close();await open('restores');await showRestore(restoreId);}
        catch(e){if(e.name==='AbortError')return;if(!$('dup-rules-dialog').open){$('dup-review-dialog').close();await open('restores');}failure(e);}finally{busy=false;controls();refresh();}
    }
    async function showRestore(id,newPage){const current=++restoreTicket;restorePage=id!==restoreId?1:newPage??restorePage;restoreId=id;try{const value=await request('/restores/'+id+'?page='+restorePage);if(current!==restoreTicket)return;
        if(!active(value)&&!finishedRestores.has(value.id)){finishedRestores.add(value.id);config.changed?.();window.RHDuplicates?.reloadGroups();}
        $('dup-restore-nav').classList.toggle('hidden',value.pages<=1);restorePages=value.pages;restorePage=value.page;$('dup-restore-page').textContent=restorePage+' / '+restorePages;$('dup-restore-prev').disabled=restorePage<=1;$('dup-restore-next').disabled=restorePage>=restorePages;$('dup-restore-result').innerHTML=`<div class="dup-plan-summary"><strong>${esc(labels[value.status]||value.status)}</strong><p>已恢复 ${value.done} / ${value.total} 项，未完成 ${value.failed} 项。恢复的文件可在原列表查看；更新检测后重新分组。</p></div>`+value.items.map(i=>`<p class="dup-rule-note">${esc(i.key)} · ${esc(i.message||labels[i.status]||i.status)}</p>`).join('');}catch(e){failure(e);}}
    function show(){if(visible)return;visible=true;generation++;controller=new AbortController();refresh();}
    function hide(){
        visible=false;generation++;clearTimeout(timer);controller?.abort();controller=null;
        $('dup-rules-dialog').close();
        if(watching.size)timer=setTimeout(refresh,2000);
    }
    function reset(){undoPage=1;undoTicket++;$('dup-undo-nav').classList.add('hidden');$('dup-restore-nav').classList.add('hidden');watching.clear();hide();data={};loadedAccount=false;lastJobs=null;$('dup-versions-dialog').close();$('dup-overview').textContent='';$('dup-reversible').textContent='';$('dup-legacy-undo').textContent='';plan=null;planId='';restoreId='';pendingPlan=null;pendingConfirms.clear();pendingRestores.clear();finishedRestores.clear();dirty=false;busy=false;feedback();fillRules();$('dup-plan-items').textContent='';$('dup-restore-result').textContent='';$('dup-ignore-items').textContent='';$('dup-restore-history').textContent='';$('dup-plan-summary').textContent='';$('dup-plan-history').textContent='';$('dup-rules-summary').textContent='先预览，再确认。暂存项的收藏会转到保留项。';}
    async function versions(videoId) {
        const ticket=++versionTicket,dialog=$('dup-versions-dialog');
        versionId=videoId;versionRows=[];
        $('dup-versions-items').innerHTML='';
        $('dup-versions-note').textContent='正在读取版本…';
        $('dup-versions-unfold').disabled=true;
        if(!dialog.open)dialog.showModal();
        try{
            const result=await request('/folds/'+encodeURIComponent(videoId));
            if(ticket!==versionTicket||!dialog.open)return;
            versionRows=result.items;
            $('dup-versions-note').textContent=`共 ${versionRows.length} 个版本 · 选择任一文件播放`;
            $('dup-versions-items').innerHTML=versionRows.map((v,i)=>`<button type="button" data-version-index="${i}"><span><strong>${esc(v.filename)}</strong><small>${esc([v.folder_label,v.resolution,bytes(v.source_size)].filter(Boolean).join(' · '))}</small></span><b>${v.id===videoId?'展示中 · ':''}播放 ↗</b></button>`).join('');
            $('dup-versions-unfold').disabled=false;
        }catch(e){if(ticket===versionTicket&&e.name!=='AbortError')$('dup-versions-note').textContent=e.message;}
    }
    async function unfold(){
        if(!versionId||$('dup-versions-unfold').disabled)return;
        const current=versionId;
        $('dup-versions-unfold').disabled=true;
        try{
            await request('/folds/'+encodeURIComponent(current),'DELETE');
            if(current===versionId)$('dup-versions-dialog').close();
            config.changed?.();
        }catch(e){if(current===versionId&&e.name!=='AbortError'){$('dup-versions-note').textContent=e.message;$('dup-versions-unfold').disabled=false;}}
    }
    function playVersion(index){
        const row=versionRows[index];if(!row)return;
        $('dup-versions-dialog').close();config.play?.({...row,media_type:'video'});
    }
    function jobsChanged(state){
        const batches=state?.batches||[];
        const terminal=[...batches,...(batches.some(active)?[]:state?.reviews||[])].filter(job=>!active(job)).map(j=>j.id).join(',');
        if(lastJobs!==null&&lastJobs!==terminal){config.changed?.();window.RHDuplicates?.reloadGroups();}
        lastJobs=terminal;
    }
    function init(options){config=options;
        $('dup-versions-dialog').addEventListener('close',()=>{versionTicket++;versionId='';versionRows=[];$('dup-versions-items').textContent='';});
        $('dup-versions-close').addEventListener('click',()=>$('dup-versions-dialog').close());
        $('dup-versions-unfold').addEventListener('click',unfold);
        $('dup-versions-items').addEventListener('click',e=>{const b=e.target.closest('[data-version-index]');if(b)playVersion(Number(b.dataset.versionIndex));});
        $('dup-overview').addEventListener('click',e=>{const b=e.target.closest('[data-tier]');if(b)filterTier(b);});
        $('dup-rule-kind').addEventListener('change',()=>chooseMode($('dup-rule-kind').value==='video'?mode:'in_place'));
        $('dup-exact').addEventListener('change',()=>chooseMode(mode));
        $('dup-quality').addEventListener('change',()=>chooseMode(mode));
        for(const id of ['dup-rule-priority','dup-rule-protected','dup-rule-removal','dup-archive-path','dup-exact','dup-upgrade','dup-auto-index'])$(id).addEventListener('input',()=>{dirty=true;});
        $('dup-plan-history').addEventListener('change',e=>loadPlan(e.target.value,1));$('dup-plan-filter').addEventListener('change',e=>{filter=e.target.value;loadPlan(planId,1);});
        $('dup-rules-dialog').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;
            if(b.dataset.organizeMode)return chooseMode(b.dataset.organizeMode);
            if(b.dataset.tier)return filterTier(b);
            if(b.dataset.undoPlan)return restoreBatch(b.dataset.undoPlan);
            if(b.id==='dup-undo-prev'||b.id==='dup-undo-next')return loadArrangements(undoPage+(b.id==='dup-undo-next'?1:-1));
            if(b.id==='dup-rules-close')return $('dup-rules-dialog').close();if(b.dataset.ruleTab)return setPane(b.dataset.ruleTab);
            if(b.id==='dup-rule-save')return save();if(b.id==='dup-rule-generate')return generate();if(b.id==='dup-plan-confirm')return confirm();if(b.id==='dup-plan-cancel')return cancel();
            if(b.dataset.planToggle)return edit(b.dataset.planGroup,b.dataset.planToggle);if(b.dataset.planSkip)return edit(b.dataset.planSkip,null,true);if(b.dataset.planMore)return more(b.dataset.planMore);
            if(b.id==='dup-plan-prev'||b.id==='dup-plan-next')return loadPlan(planId,page+(b.id==='dup-plan-next'?1:-1));
            if(b.id==='dup-ignore-prev'||b.id==='dup-ignore-next')return ignores(b.id==='dup-ignore-next'?1:-1);if(b.dataset.ruleUnignore)return unignore(b.dataset.ruleUnignore);
            if(b.id==='dup-restore-prev'||b.id==='dup-restore-next')return showRestore(restoreId,restorePage+(b.id==='dup-restore-next'?1:-1));if(b.dataset.restoreId)return showRestore(b.dataset.restoreId);
        });
        document.addEventListener('visibilitychange',()=>{if((visible||watching.size)&&!document.hidden)refresh();else clearTimeout(timer);});
    }
    window.RHDuplicateRules={init,chooseMode,versions,unfold,playVersion,jobsChanged,show,hide,reset,open,setPane,refresh,save,generate,loadPlan,edit,more,confirm,cancel,ignores,unignore,restoreBatch,showRestore,loadArrangements};
})();
