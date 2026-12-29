export function metres(value) {
  return value===null ? '—' : value.toFixed(2)+' m';
}

export function summaryText(stats) {
  return '最大水深 '+metres(stats.maxDepth)+'　標高差 '+metres(stats.delta);
}

// Use horizontal distance on the x axis and one elevation scale for the
// terrain and the water surface. Leave holes for missing elevation samples.
export function drawProfile(canvas,rows,stats,exporting=false) {
  const width=exporting ? 960 : canvas.clientWidth;
  const height=exporting ? 400 : canvas.clientHeight;
  const scale=exporting ? 2 : Math.min(3,window.devicePixelRatio||1);
  canvas.width=Math.round(width*scale);
  canvas.height=Math.round(height*scale);
  const ctx=canvas.getContext('2d');
  ctx.scale(scale,scale);
  ctx.fillStyle='#fff';
  ctx.fillRect(0,0,width,height);
  if(exporting) {
    ctx.fillStyle='#123944';
    ctx.font='bold 18px system-ui';
    ctx.fillText('地形断面図　'+summaryText(stats),12,28);
    ctx.font='13px system-ui';
    if (stats.maxDepth!==null) ctx.fillText('湖底標高・水深　国土地理院の湖水深タイル・基準水面標高タイルを加工　maps.gsi.go.jp/development/ichiran.html',12,height-30);
    if (rows.some(r=>r.elevation!==null && r.depth===null)) ctx.fillText('地表の標高　© Mapterhorn Terrain　原典一覧　mapterhorn.com/attribution/',12,height-10);
  }
  const left=52,right=width-12,top=exporting?52:10,bottom=height-(exporting?72:22);
  const length=rows.at(-1).distance;
  const span=Math.max(1,stats.top-stats.min);
  const low=stats.min-span*.06;
  const x=r=>left+(right-left)*r.distance/length;
  const y=h=>bottom-(bottom-top)*(h-low)/(span*1.12);
  ctx.fillStyle='#f2f8f8';
  ctx.fillRect(left,top,right-left,bottom-top);

  // Each pair forms a trapezoid. At a shoreline, stop the blue fill
  // at the last measured water sample rather than painting over land.
  function area(value,base,color) {
    ctx.beginPath();
    for(let i=1;i<rows.length;i++) {
      const a=rows[i-1], b=rows[i];
      if(value(a)===null || value(b)===null) continue;
      ctx.moveTo(x(a),y(value(a)));
      ctx.lineTo(x(b),y(value(b)));
      ctx.lineTo(x(b),base(b));
      ctx.lineTo(x(a),base(a));
      ctx.closePath();
    }
    ctx.fillStyle=color;
    ctx.fill();
  }
  area(r=>r.elevation,()=>bottom,'#c7ac82');
  area(r=>r.depth===null?null:r.elevation+r.depth,r=>y(r.elevation),'#5db8e4');

  ctx.font=(exporting?'14':'11')+'px system-ui';
  ctx.fillStyle='#274c56';
  ctx.textAlign='right';
  const ticks=bottom-top>100?4:2;
  for(let i=0;i<=ticks;i++) {
    const h=stats.min+span*i/ticks, py=y(h);
    ctx.fillText(+h.toFixed(span<10?2:1)+' m',left-5,py+4,left-6);
    ctx.fillStyle='#183e4b22';
    ctx.fillRect(left,py,right-left,1);
    ctx.fillStyle='#274c56';
  }
  ctx.beginPath();
  let gap=true;
  for(const r of rows) {
    if(r.elevation===null) {gap=true;continue;}
    if(gap) ctx.moveTo(x(r),y(r.elevation));
    else ctx.lineTo(x(r),y(r.elevation));
    gap=false;
  }
  ctx.strokeStyle='#68502f';
  ctx.lineWidth=1.4;
  ctx.stroke();
  ctx.fillText(metres(length)+'  B',right,bottom+16);
  ctx.textAlign='left';
  ctx.fillText('A  0 m',left,bottom+16);
  if(width>360) {
    ctx.textAlign='center';
    ctx.fillText(metres(length/2),(left+right)/2,bottom+16);
  }
  return {top,bottom,x};
}
