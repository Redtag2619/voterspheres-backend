export function vendorFilingImage(record){
 const references=[record.image_number,record.fec_image_number,record.original_filing_image_number].filter(value=>typeof value==='string'&&/^[0-9]{10,30}$/.test(value));
 const distinct=[...new Set(references)];
 if(distinct.length!==1)return {filing_image_number:null,filing_image_url:null,filing_image_status:distinct.length?'conflicting_references':'not_retained'};
 return {filing_image_number:distinct[0],filing_image_url:'https://docquery.fec.gov/cgi-bin/fecimg/?'+distinct[0],filing_image_status:'available'};
}
