// Compose translucent linework over the terrain. With multiply blending a
// white glyph halo disappears, leaving dark text unreadable in deep water.
export function paleLayers(layers) {
  const ink='#0d3454', halo='rgba(244,252,255,0.96)';
  const result=[];
  for (const layer of layers) {
    if (['background','行政区画','水域'].includes(layer.id)) continue;
    const {paint}=layer;
    if (layer.id==='等深線') {
      // The narrow dark edge is visible on the shelf, the light stroke at depth.
      result.push({...layer,id:'等深線の縁',paint:{
        'line-color':'#113f61','line-width':1.8,'line-opacity':0.45,
      }});
      layer.paint={'line-color':'#c3edfa','line-width':0.85,'line-opacity':0.7};
    } else if (layer.id==='等深線数値部') {
      layer.paint={'text-color':ink,'text-halo-color':halo,'text-halo-width':1.4};
    } else if (layer.id==='等高線') {
      // Retain the subdued land contours when switching from multiply to alpha.
      paint['line-color']='rgba(65,58,18,0.28)';
    } else if (layer.id==='等高線数値部') {
      paint['text-color']='#685736';
      paint['text-halo-width']=1;
    } else if (layer['source-layer']==='Anno' && layer.layout?.['text-writing-mode'] &&
               paint?.['text-color']?.[0]==='match') {
      // Preserve the GSI label palette except for the two faint grays. These
      // look much lighter once the white halos are actually visible.
      const fallback=paint['text-color'].map(value=>
        value==='rgba(140,140,140,1)' || value==='rgba(144,144,144,1)' ? '#47575d' : value);
      const code=['get','vt_code'];
      paint['text-color']=['match',code,321,ink,
        [311,312,313,314,315,316],'#34312b',fallback];
      paint['text-halo-color']=['match',code,321,halo,'rgba(255,255,255,0.85)'];
      paint['text-halo-width']=['match',code,321,1.6,1];
      if (!layer.layout['symbol-placement'] || layer.layout['symbol-placement']==='point') {
        // Leave space for the measuring point when centered on a lake name.
        layer.layout['text-offset']=['match',code,321,['literal',[0,-1.5]],['literal',[0,0]]];
      }
    }
    result.push(layer);
  }
  return result;
}
