// Keep the select as the source of values for the Premiere panel.
(function(){
  'use strict';
  let active=null;
  const hints={
    balanced:'Good for most shots',
    accurate:'Search farther for fast movement',
    fast:'Search a smaller area for speed',
    ultra:'Up to 2160 px · best for fine detail'
  };
  function close(){
    if(!active)return;
    active.button.setAttribute('aria-expanded','false');
    active.button.removeAttribute('aria-activedescendant');
    active.button.removeAttribute('aria-controls');
    active.menu.remove();
    active=null;
  }
  function setup(select){
    const button=document.createElement('button');
    button.type='button';
    button.id=select.id+'Picker';
    button.className=select.className+' ot-picker';
    button.setAttribute('role','combobox');
    button.setAttribute('aria-expanded','false');
    button.setAttribute('aria-haspopup','listbox');
    const name=select.getAttribute('aria-label');
    const label=document.createElement('span');
    button.appendChild(label);
    const text=o=>o?o.text.split(' - ')[0]:'';
    const title=o=>select.id==='quality2'||select.id==='stride2'?text(o):o?o.text:'';
    function sync(){
      const value=title(select.options[select.selectedIndex])||name;
      label.textContent=value;
      button.title=value;
      button.setAttribute('aria-label',name+', '+value);
      button.disabled=select.disabled||!Array.from(select.options).some(o=>o.value&&!o.disabled);
      if(active&&active.button===button)close();
    }
    let fetching=false;
    async function open(key){
      if(fetching)return;
      close();
      if(button.disabled)return;
      if(select.beforeOpen){
        fetching=true;
        button.focus();
        button.setAttribute('aria-busy','true');
        label.textContent='Loading layers…';
        let cancelled=false;
        const cancel=()=>{cancelled=true;};
        button.addEventListener('blur',cancel);
        try{
          const ready=await select.beforeOpen();
          if(!ready||cancelled||button.disabled||active)return;
        }finally{
          fetching=false;
          button.removeEventListener('blur',cancel);
          button.removeAttribute('aria-busy');
          sync();
        }
      }
      const menu=document.createElement('div');
      menu.className='ot-options';
      menu.id=select.id+'Options';
      menu.setAttribute('role','listbox');
      menu.setAttribute('aria-label',name);
      const options=Array.from(select.options).filter(o=>!o.disabled);
      let cursor=Math.max(0,options.findIndex(o=>o.selected));
      let pointed=null,query='',lastKeyAt=0;
      function commit(i){
        const changed=select.selectedIndex!==options[i].index;
        select.selectedIndex=options[i].index;
        close();sync();
        if(changed){
          select.dispatchEvent(new Event('input',{bubbles:true}));
          select.dispatchEvent(new Event('change',{bubbles:true}));
        }
      }
      function highlight(i){
        cursor=(i+options.length)%options.length;
        const row=menu.children[cursor];
        if(pointed)pointed.classList.remove('pointed');
        row.classList.add('pointed');
        pointed=row;
        button.setAttribute('aria-activedescendant',row.id);
        if(row.offsetTop<menu.scrollTop)menu.scrollTop=row.offsetTop;
        else if(row.offsetTop+row.offsetHeight>menu.scrollTop+menu.clientHeight)
          menu.scrollTop=row.offsetTop+row.offsetHeight-menu.clientHeight;
      }
      options.forEach((o,i)=>{
        const row=document.createElement('div');
        row.id=menu.id+i;
        row.setAttribute('role','option');
        row.setAttribute('aria-selected',String(o.selected));
        row.textContent=title(o);
        const hint=select.id==='quality2'?hints[o.value]:select.id==='stride2'&&o.value==='0'?'Keep keyframes where motion changes':'';
        if(hint){
          const desc=document.createElement('small');
          desc.textContent=hint;
          row.appendChild(desc);
        }
        row.onmousedown=e=>e.preventDefault();
        row.onclick=()=>commit(i);
        menu.appendChild(row);
      });
      document.body.appendChild(menu);
      const b=button.getBoundingClientRect(),below=innerHeight-b.bottom-10,above=b.top-10;
      const width=Math.min(innerWidth-16,Math.max(b.width,205));
      menu.style.width=width+'px';
      menu.style.left=Math.max(8,Math.min(b.left,innerWidth-width-8))+'px';
      const up=below<menu.offsetHeight&&above>below;
      menu.dataset.side=up?'above':'below';
      menu.style.maxHeight=Math.min(300,Math.max(60,up?above:below))+'px';
      menu.style[up?'bottom':'top']=(up?innerHeight-b.top+4:b.bottom+4)+'px';
      button.setAttribute('aria-expanded','true');
      button.setAttribute('aria-controls',menu.id);
      active={button,menu,width:innerWidth,height:innerHeight,top:b.top,key(k){
        if(k==='Enter'||k===' ')commit(cursor);
        else if(k==='Escape')close();
        else if(k==='Home')highlight(0);
        else if(k==='End')highlight(options.length-1);
        else if(k==='ArrowDown'||k==='ArrowUp')highlight(cursor+(k==='ArrowDown'?1:-1));
        else {
          const now=Date.now(), letter=k.toLowerCase();
          query=now-lastKeyAt>500?letter:query+letter;
          lastKeyAt=now;
          let match=options.findIndex(o=>title(o).toLowerCase().startsWith(query));
          if(match<0&&query.length>1){
            query=letter;
            match=options.findIndex(o=>title(o).toLowerCase().startsWith(query));
          }
          if(match>=0)highlight(match);
        }
      }};
      highlight(cursor);
      if(key&&active)active.key(key);
    }
    button.onclick=()=>active&&active.button===button?close():open();
    button.onkeydown=e=>{
      if(fetching&&e.key==='Escape'){button.blur();return;}
      if(e.key==='Tab'){close();return;}
      const typeahead=e.key.length===1&&e.key!==' '&&!e.ctrlKey&&!e.altKey&&!e.metaKey;
      if(!typeahead&&!['ArrowDown','ArrowUp','Enter',' ','Home','End','Escape'].includes(e.key))return;
      e.stopPropagation();
      e.preventDefault();
      if(active&&active.button===button)active.key(e.key);
      else if(e.key!=='Escape'){
        open(typeahead?e.key:null);
      }
    };
    select.after(button);
    for(const l of Array.from(select.labels||[]))l.htmlFor=button.id;
    select.hidden=true;
    select.addEventListener('change',sync);
    new MutationObserver(sync).observe(select,{childList:true,subtree:true,attributes:true,attributeFilter:['disabled','selected','label']});
    sync();
  }
  document.addEventListener('pointerdown',e=>{
    if(active&&!active.button.contains(e.target)&&!active.menu.contains(e.target))close();
  },true);
  document.addEventListener('focusin',e=>{if(active&&e.target!==active.button)close();});
  document.addEventListener('scroll',e=>{if(active&&e.target!==active.menu&&Math.abs(active.button.getBoundingClientRect().top-active.top)>1)close();},true);
  window.addEventListener('blur',close);
  window.addEventListener('resize',()=>{if(active&&(active.width!==innerWidth||active.height!==innerHeight))close();});
  document.querySelectorAll('select.lg-select').forEach(setup);
})();
