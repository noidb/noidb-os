import {createHash} from 'node:crypto';
import {calculateReceivingCost} from './receiving-cost';
import type {VendorOrderDraftLine} from './vendor-order/types';
export interface SimpleReceivingInput {quantity:number;unitPrice:number;usedImmediately:boolean}
export function assertReceivingRecordPreserved(current:VendorOrderDraftLine|undefined,incoming:VendorOrderDraftLine){
 if(!current?.receivingHistory?.length)return;
 const fields=['receivedQuantity','receivedUnitPrice','receivedVat','receivedCostVatIncluded','receivedUsedImmediatelyAt','receivingHistory','receivingCompletedAt','receivingCompletionToken','receivingShortfallQuantity','isStockReplenishment'] as const;
 if(fields.some(key=>JSON.stringify(current[key])!==JSON.stringify(incoming[key])))throw new Error('간단 입고기록이 변경되었습니다. 발주서를 새로 열어 주세요.');
}
export function simpleReceivingPlan(line:VendorOrderDraftLine,input:SimpleReceivingInput){
 if(!Number.isSafeInteger(input.quantity)||input.quantity<0||input.quantity>line.shortageQuantity||!Number.isSafeInteger(input.unitPrice)||input.unitPrice<0||input.unitPrice>1_000_000_000||typeof input.usedImmediately!=='boolean')throw new Error('받은 수량과 입고단가를 확인해 주세요.');
 const cost=calculateReceivingCost(input.unitPrice);
 const token=createHash('sha256').update(JSON.stringify([line,input])).digest('hex');
 return {token,skuId:line.skuId,beforeQuantity:line.receivedQuantity||0,quantity:input.quantity,beforeUnitPrice:line.receivedUnitPrice||0,unitPrice:input.unitPrice,usedImmediately:input.usedImmediately,...cost};
}
export function saveSimpleReceivingLine(current:VendorOrderDraftLine,before:VendorOrderDraftLine,input:SimpleReceivingInput,now:string):VendorOrderDraftLine{
 if(JSON.stringify(current)!==JSON.stringify(before))throw new Error('다른 기기에서 발주서가 변경되었습니다. 다시 확인해 주세요.');
 const p=simpleReceivingPlan(current,input);const {receivingHistory,...backup}=current;
 return {...current,receivedQuantity:p.quantity,receivedUnitPrice:p.unitPrice,receivedVat:p.vat,receivedCostVatIncluded:p.costVatIncluded,receivedUsedImmediatelyAt:p.usedImmediately?now:undefined,receivedCostAppliedAt:undefined,receivingCompletedAt:p.quantity>=current.shortageQuantity?current.receivingCompletedAt:undefined,receivingCompletionToken:p.quantity>=current.shortageQuantity?current.receivingCompletionToken:undefined,updatedAt:now,receivingHistory:[...(receivingHistory||[]),{savedAt:now,record:backup}]};
}

/** 2026-12-18: 발주 카드 '수량 수정' — 주문보다 적게 온 경우 받은 수량(누적)과 남은 수량 처리 방법.
 *  close = 남은 수량은 더 안 옴(카드 정리, 재발주 대기에도 안 넣음), wait = 받은 수량만 저장하고 카드 남김(남은 수량 기다림). */
export interface PartialReceivingInput {receivedQuantity:number;remainder:'close'|'wait'}
export function isPartialReceivingInput(value:unknown):value is PartialReceivingInput{
 const v=value as PartialReceivingInput|null;
 return Boolean(v&&Number.isSafeInteger(v.receivedQuantity)&&v.receivedQuantity>=0&&(v.remainder==='close'||v.remainder==='wait'));
}
function partialFor(line:VendorOrderDraftLine,partial?:PartialReceivingInput){
 if(!partial||partial.receivedQuantity>=line.shortageQuantity)return undefined;
 if(!isPartialReceivingInput(partial))throw new Error('받은 수량을 확인해 주세요.');
 if(partial.remainder==='wait'&&partial.receivedQuantity<=0)throw new Error('받은 수량이 0개면 카드를 그대로 두면 됩니다. 받은 수량을 입력해 주세요.');
 return partial;
}
/** 이미 같은 내용으로 저장된 줄인지(같은 요청이 두 번 와도 한 번만 저장). */
export function receivingAlreadySaved(line:VendorOrderDraftLine,isStockReplenishment:boolean,partial?:PartialReceivingInput){
 if(Boolean(line.isStockReplenishment)!==isStockReplenishment)return false;
 const p=partialFor(line,partial);
 if(!p)return Boolean(line.receivingCompletedAt&&line.receivedQuantity===line.shortageQuantity);
 if(p.remainder==='wait')return !line.receivingCompletedAt&&line.receivedQuantity===p.receivedQuantity;
 return Boolean(line.receivingCompletedAt&&line.receivedQuantity===p.receivedQuantity&&line.receivingShortfallQuantity===line.shortageQuantity-p.receivedQuantity);
}
export function completeReceivingPlan(line:VendorOrderDraftLine,isStockReplenishment:boolean,partial?:PartialReceivingInput){
 if(typeof isStockReplenishment!=='boolean'||!Number.isSafeInteger(line.shortageQuantity)||line.shortageQuantity<=0)throw new Error('입고완료할 주문수량과 재고보충 여부를 확인해 주세요.');
 const p=partialFor(line,partial);
 const alreadyCompleted=Boolean(line.receivingCompletionToken&&receivingAlreadySaved(line,isStockReplenishment,partial));
 const key=p?['complete-receiving',line,isStockReplenishment,p]:['complete-receiving',line,isStockReplenishment];
 return {token:alreadyCompleted?line.receivingCompletionToken!:createHash('sha256').update(JSON.stringify(key)).digest('hex'),skuId:line.skuId,beforeQuantity:line.receivedQuantity||0,quantity:p?p.receivedQuantity:line.shortageQuantity,isStockReplenishment,alreadyCompleted};
}
export function completeReceivingLine(current:VendorOrderDraftLine,before:VendorOrderDraftLine,isStockReplenishment:boolean,now:string,partial?:PartialReceivingInput):VendorOrderDraftLine{
 const requested=completeReceivingPlan(before,isStockReplenishment,partial);
 if(current.receivingCompletionToken===requested.token&&receivingAlreadySaved(current,isStockReplenishment,partial))return current;
 if(JSON.stringify(current)!==JSON.stringify(before))throw new Error('다른 기기에서 발주 품목이 변경되었습니다. 입고완료 내용을 다시 확인해 주세요.');
 const {receivingHistory,...backup}=current;
 const history=[...(receivingHistory||[]),{savedAt:now,record:backup}];
 const p=partialFor(current,partial);
 if(p?.remainder==='wait')return {...current,isStockReplenishment,receivedQuantity:p.receivedQuantity,receivingCompletedAt:undefined,receivingCompletionToken:requested.token,receivingShortfallQuantity:undefined,reorderPendingQuantity:0,reorderRequestedAt:undefined,updatedAt:now,receivingHistory:history};
 if(p){const left=current.shortageQuantity-p.receivedQuantity;return {...current,isStockReplenishment,receivedQuantity:p.receivedQuantity,receivingCompletedAt:now,receivingCompletionToken:requested.token,receivingShortfallQuantity:left,reorderPendingQuantity:0,reorderRequestedAt:undefined,updatedAt:now,receivingHistory:history};}
 return {...current,isStockReplenishment,receivedQuantity:current.shortageQuantity,receivingCompletedAt:now,receivingCompletionToken:requested.token,receivingShortfallQuantity:undefined,reorderPendingQuantity:0,reorderRequestedAt:undefined,updatedAt:now,receivingHistory:history};
}
