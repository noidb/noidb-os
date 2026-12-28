const LAURA_WEBHOOK_SECRET = '여기에_임의의_긴_영문_비밀번호를_입력';

const PRODUCT_INPUT_HEADERS = [
  '등록여부','거래처','성별','카테고리','모델명/품번','상품명','색상목록','사이즈목록',
  '원가(부가세포함)','쿠팡 판매가','치수','창고번호'
];
const LEGACY_PRODUCT_DB_HEADERS = [
  '거래처','성별','카테고리','모델명/품번','모델SKU','이미지','상품명','색상','주얼리사이즈','치수',
  '원가(부가세포함)','쿠팡 판매가','공급가','권장소비자가격','SKU ID','발주가능상태','제품링크',
  '마진','바코드','현재고','누적입고','총입고','반출누계','누적발주','미입고','최근발주수량',
  '최근입고일','이전쿠팡공급가','최근쿠팡공급가','공급가차이','공급가확인',
  '창고번호','SKU매칭상태','SKU매칭점수','SKU최초발견일','쿠팡 노출가','기본순서','노출상품ID','옵션ID'
];
const PRODUCT_DB_HEADERS = [
  '현재상태','거래처','성별','카테고리','모델명/품번','모델SKU','창고번호','SKU ID','이미지','상품명','색상',
  '주얼리사이즈','치수','원가(부가세포함)','쿠팡 판매가','공급가','발주가능상태','제품링크',
  '마진','바코드','창고재고','누적입고','미입고','최근발주일',
  '최근입고일','이전쿠팡공급가','최근쿠팡공급가','공급가차이','공급가확인',
  '쿠팡 노출가','쿠팡재고','기본순서','노출상품ID','옵션ID','패키지','제조국명'
];
const COUNTRY_AUDIT_SOURCE_SHEET = '전수조사의 사본 1';
const PO_HISTORY_SHEET = '_발주이력';
const INBOUND_HISTORY_SHEET = '_입고요약';
const SKU_MASTER_SHEET = '_SKU마스터';
const PO_PICKING_SHEET = '발주서 출력';
const PO_SHIPMENT_SHEET = '쉽먼트전송';
const COUPON_ISSUE_SHEET = '쿠폰발행';
const QUOTE_QUEUE_SHEET = '견적서대기';
const SKU_REPLACEMENT_SHEET = '_SKU교체이력';
const PO_HISTORY_HEADERS = ['고유키','발주번호','SKU ID','물류센터','발주현황','상품명','바코드','입고예정일','발주일','발주수량','확정수량','입고수량','매입가','공급가','부가세','반영일'];
const INBOUND_HISTORY_HEADERS = ['데이터세트','발주번호','입고예정일','SKU ID','상품명','입고수량','반출','순입고','최근입고일','이전공급가일','이전공급가','최근공급가일','최근공급가','반영일'];
const SKU_MASTER_HEADERS = ['SKU ID','상품명','바코드','발주가능상태','최초발견일','최근확인일'];
const PO_PICKING_HEADERS = ['물류센터','발주서 번호','발주일시','입고예정일','창고번호','상품코드(SKU ID)','상품명','바코드','원가','매입가','발주수량','업체납품가능수량','거래처'];
const PO_SHIPMENT_HEADERS = ['합배송묶음','발주서 NO','물류센터','입고예정일','상품코드(SKU ID)','상품명','발주수량','납품가능수량','입고수량','공급가','전송확인'];
const COUPON_ISSUE_HEADERS = ['입고예정일','상품코드(SKU ID)','상품명'];
const QUOTE_QUEUE_HEADERS = ['모델명','성별','카테고리','SKU행수','저장일시','견적서정보'];
const SKU_REPLACEMENT_HEADERS = ['처리일시','이전모델명','새모델명','이전 SKU ID','이전 바코드','창고번호','처리상태','연결묶음','기존행전체정보','새행연결전정보'];

function setupProductDbSheets() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const legacyPicking = ss.getSheetByName('발주피킹');
  if (legacyPicking && !ss.getSheetByName(PO_PICKING_SHEET)) legacyPicking.setName(PO_PICKING_SHEET);
  try { ss.rename('노이드비 상품DB'); } catch (error) { /* keep current name if rename is unavailable */ }
  const db = getOrCreateSheet_(ss, '제품DB');
  removeObsoleteProductInputSheet_(ss);
  const poHistory = getOrCreateSheet_(ss, PO_HISTORY_SHEET);
  const inboundHistory = getOrCreateSheet_(ss, INBOUND_HISTORY_SHEET);
  const skuMaster = getOrCreateSheet_(ss, SKU_MASTER_SHEET);
  const poPicking = getOrCreateSheet_(ss, PO_PICKING_SHEET);
  const poShipment = getOrCreateSheet_(ss, PO_SHIPMENT_SHEET);
  const couponIssue = getOrCreateSheet_(ss, COUPON_ISSUE_SHEET);
  const quoteQueue = getOrCreateSheet_(ss, QUOTE_QUEUE_SHEET);
  const replacementHistory = getOrCreateSheet_(ss, SKU_REPLACEMENT_SHEET);
  syncProductDbHeaders_(db);
  syncHeaders_(poHistory, PO_HISTORY_HEADERS);
  syncInboundHistoryHeaders_(inboundHistory);
  syncHeaders_(skuMaster, SKU_MASTER_HEADERS);
  syncHeaders_(poPicking, PO_PICKING_HEADERS);
  syncHeaders_(poShipment, PO_SHIPMENT_HEADERS);
  syncHeaders_(couponIssue, COUPON_ISSUE_HEADERS);
  syncHeaders_(quoteQueue, QUOTE_QUEUE_HEADERS);
  syncHeaders_(replacementHistory, SKU_REPLACEMENT_HEADERS);
  const obsoleteSkuMatch = ss.getSheetByName('SKU매칭확인');
  if (obsoleteSkuMatch) ss.deleteSheet(obsoleteSkuMatch);
  poHistory.hideSheet();
  inboundHistory.hideSheet();
  skuMaster.hideSheet();
  quoteQueue.hideSheet();
  replacementHistory.hideSheet();
  purgeNonRocketSkus_(db, skuMaster);
  normalizeTextColumn_(db, dbColumn_('상품명') + 1);
  normalizeTextColumn_(skuMaster, 2);
  normalizeTextColumn_(poHistory, 6);
  normalizeTextColumn_(poPicking, 7);
  normalizeTextColumn_(poShipment, 6);
  normalizeQuoteQueuePayloads_(quoteQueue);
  normalizeStoredDrafts_();
  normalizeSuppliers_(db);
  normalizeCurrentStatusLabels_(db);
  // 기존 제품DB의 현재상태는 판매중지 등 수기 상태를 포함하므로 두 승인대기 명칭 외에는 수정하지 않습니다.
  promoteReplacementPendingRows_(ss, db);
  const retiredRemoved = purgeRetiredProductRows_(ss, db);
  const replacementRepair = repairReplacementDataFromHistory_(ss, db);
  const duplicateRemoved = 0;
  normalizeCatalogIdColumns_(db);
  formatProductDb_(db);
  ensureProductDbDefaultOrder_(db);
  refreshPurchasePrintProductLinks_(ss, db);
  normalizeRecentInboundDates_(db);
  formatCouponIssueSheet_(couponIssue);
  ensureWeeklyCouponTrigger_(ss);
  getImageFolder_();
  ss.getSheets().forEach(sheet => {
    // 2026-10-23 사용자 지침: 재등록 목록(판매중지SKU·실적저조SKU·그 외 재등록SKU)과 비관리SKU 탭은 절대 지우지 않는다.
    if (REREGISTRATION_SOURCE_TABS_.concat(['비관리SKU', '_보관_비관리SKU_20261008']).includes(sheet.getName())) return;
    if (!['제품DB',COUNTRY_AUDIT_SOURCE_SHEET,PO_HISTORY_SHEET,INBOUND_HISTORY_SHEET,SKU_MASTER_SHEET,PO_PICKING_SHEET,PO_SHIPMENT_SHEET,COUPON_ISSUE_SHEET,QUOTE_QUEUE_SHEET,SKU_REPLACEMENT_SHEET].includes(sheet.getName())) ss.deleteSheet(sheet);
  });
  SpreadsheetApp.getUi().alert('상품DB 설정 완료\n구 SKU 정리: ' + retiredRemoved + '행\n교체이력 정보 복구: ' + replacementRepair.restoredFields + '칸\n사라진 기존행 복구: ' + replacementRepair.restoredRows + '행\n중복 정리: ' + duplicateRemoved + '행');
}

function doPost(e) {
  try {
    const data = JSON.parse(e.postData.contents || '{}');
    if (LAURA_WEBHOOK_SECRET && data.secret !== LAURA_WEBHOOK_SECRET) {
      return json_({ ok: false, error: 'unauthorized' });
    }

    if (data.action === 'cloudDraftSave') return saveCloudDraft_(data.record);
    if (data.action === 'cloudDraftList') return listCloudDrafts_();
    if (data.action === 'cloudDraftDelete') return deleteCloudDraft_(String(data.model || ''));
    if (data.action === 'quoteQueueList') return listQuoteQueue_();
    if (data.action === 'quoteQueueClear') return clearQuoteQueue_(String(data.gender || ''), String(data.category || ''));
    if (data.action === 'quoteQueueDeleteModel') return deleteQuoteQueueModel_(String(data.model || ''));
    if (data.action === 'supplierList') return listSuppliers_();

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    // 2026-12-08 도매꾹용: 제품DB·다른 탭은 건드리지 않고 '재고과다' 탭에만 저장한다.
    if (data.action === 'saveOverstock') return saveOverstock_(ss, data);
    if (data.action === 'undoReplacementLink') {
      const blockedReason = replacementUndoBlockedReason_(ss, String(data.model || ''), String(data.replacementSku || ''));
      if (blockedReason) return json_({ ok: false, error: blockedReason });
    }
    const db = getOrCreateSheet_(ss, '제품DB');
    const registrationUsesCurrentLayout = data.action === 'checkModel' || data.syncMode === 'reregisterStopped';
    if (!registrationUsesCurrentLayout) {
      removeObsoleteProductInputSheet_(ss);
      syncProductDbHeaders_(db);
      normalizeCurrentStatusLabels_(db);
    }

    if (data.action === 'linkReplacementExisting') {
      return linkExistingReplacement_(ss, db, String(data.model || ''), String(data.replacementSku || ''), Boolean(data.forceLegacyOptions), data.productDbRows || []);
    }
    if (data.action === 'deleteReplacementLegacyRows') {
      return deleteReplacementLegacyRows_(ss, db, String(data.model || ''), String(data.replacementSku || ''), Boolean(data.confirmed));
    }
    if (data.action === 'undoReplacementLink') {
      return undoReplacementLink_(ss, db, String(data.model || ''), String(data.replacementSku || ''));
    }
    if (data.action === 'normalizeCatalogIds') {
      return json_({ ok: true, normalized: normalizeCatalogIdColumns_(db) });
    }
    if (data.action === 'repairSkuUploadDuplicates') {
      return repairSkuUploadDuplicates_(db, data.mappings || []);
    }
    if (data.action === 'migrateInventoryTracking') {
      const obsoleteSkuMatch = ss.getSheetByName('SKU매칭확인');
      if (obsoleteSkuMatch) ss.deleteSheet(obsoleteSkuMatch);
      const tracking = applyInventoryTracking_(ss, db);
      formatProductDb_(db);
      return json_({ ok: true, columns: PRODUCT_DB_HEADERS.length, packageColumn: dbColumn_('패키지') + 1,
        skuMatchSheetDeleted: !ss.getSheetByName('SKU매칭확인'), tracking: tracking });
    }

    if (data.action === 'importSkuMaster') return importSkuMaster_(ss, db, data.items || []);
    if (data.action === 'importCoupangExtract') return importCoupangExtract_(db, data.items || []);
    if (data.action === 'importInboundSummary') return importInboundSummary_(ss, db, data);
    if (data.action === 'importPurchaseOrders') return importPurchaseOrders_(ss, db, data.items || []);

    if (data.action === 'checkModel') {
      const checkedModel = String(data.model || '').trim();
      const eligibility = reregistrationEligibility_(db, checkedModel);
      // 2026-11-11: 기존 모델에 컬러만 추가하는 등록을 위해, 모든 탭에 이미 있는 모델SKU 목록도 함께 돌려준다.
      const existingSkus = eligibility.duplicate ? existingModelSkuKeys_(ss, db, checkedModel) : [];
      return json_(Object.assign({ ok: true }, eligibility, { existingSkus: existingSkus }));
    }

    const model = Array.isArray(data.productInputRow) ? String(data.productInputRow[4] || '').trim() : '';
    const operationId = String(data.operationId || '').trim();
    if (!/^[A-Za-z0-9_-]{12,120}$/.test(operationId)) {
      return json_({ ok: false, error: '등록 작업번호가 올바르지 않습니다.' });
    }
    const operationKey = 'product-registration:' + operationId;
    const operationCache = CacheService.getScriptCache();
    const registrationLock = LockService.getScriptLock();
    registrationLock.waitLock(30000);
    try {
      const cached = operationCache.get(operationKey);
      if (cached) return json_(JSON.parse(cached));

      // 2026-11-11: 기존 모델에 컬러만 추가. 기존 행은 건드리지 않고, 어느 탭에도 없는 새 모델SKU 행만 제품DB에 붙인다.
      if (data.syncMode === 'addColors') {
        if (String(data.replacementSku || '').trim()) {
          return json_({ ok: false, error: '재등록 상품에는 컬러 추가를 쓸 수 없습니다.' });
        }
        const addResult = addColorsToExistingModel_(ss, db, model, data);
        if (data.quoteRecord) saveQuoteQueue_(ss, data.quoteRecord);
        const colorResult = Object.assign({ ok: true, duplicate: false, colorsAdded: true, quoteQueued: Boolean(data.quoteRecord) }, addResult);
        operationCache.put(operationKey, JSON.stringify(colorResult), 21600);
        return json_(colorResult);
      }

      const duplicate = model && (registrationUsesCurrentLayout ? reregistrationEligibility_(db, model).duplicate : modelExists_(db, model));
      if (duplicate && data.syncMode !== 'reregisterStopped') {
        const duplicateResult = { ok: true, duplicate: true, skipped: true };
        operationCache.put(operationKey, JSON.stringify(duplicateResult), 21600);
        return json_(duplicateResult);
      }

      if (String(data.replacementSku || '').trim()) {
        return json_({ ok: false, error: '재등록 상품은 먼저 [기존 등록행에 연결]을 눌러 이관 내용을 확인해주세요. 일반 저장만으로는 기존행을 교체하지 않습니다.' });
      }

      if (duplicate) planReregistration_(db, model, data.productDbRows || []);
      const imageFormulas = saveProductImages_(data.productImages || [], Boolean(duplicate));
      let rows = Array.isArray(data.productDbRows) ? data.productDbRows.map(row => {
        const next = row.slice(0, PRODUCT_DB_HEADERS.length);
        const imageColumn = dbColumn_('이미지');
        const filename = String(next[imageColumn] || '');
        if (imageFormulas[filename]) next[imageColumn] = imageFormulas[filename];
        // This is the incoming array copy, not the stored row. Blank input is
        // ignored by planReregistration_, leaving the existing IMAGE cell intact.
        else if (duplicate) next[imageColumn] = '';
        return next;
      }) : [];

      if (duplicate) {
        const registrationStage = reregisterModel_(ss, db, model, rows, operationId);
        if (data.quoteRecord) saveQuoteQueue_(ss, data.quoteRecord);
        const result = { ok: true, duplicate: false, updated: true, reregistered: true, registrationStage: registrationStage, quoteQueued: Boolean(data.quoteRecord) };
        operationCache.put(operationKey, JSON.stringify(result), 21600);
        return json_(result);
      }

      // New models retain the existing new-product writer; existing models keep their layout.
      if (registrationUsesCurrentLayout) {
        removeObsoleteProductInputSheet_(ss);
        syncProductDbHeaders_(db);
        normalizeCurrentStatusLabels_(db);
      }
      const replacementSku = String(data.replacementSku || '').trim();
      if (replacementSku) rows = prepareReplacementRows_(ss, db, replacementSku, model, rows);
      else rows.forEach(row => {
        if (!String(row[dbColumn_('SKU ID')] || '').trim()) row[dbColumn_('현재상태')] = '신상승인대기';
      });

      const replacementSummary = rows && rows.replacementSummary ? rows.replacementSummary : null;
      backupProductDbSheet_(ss, db, '상품저장');
      upsertProduct_(db, data.productInputRow, rows);
      if (data.quoteRecord) saveQuoteQueue_(ss, data.quoteRecord);
      const result = { ok: true, duplicate: false, updated: Boolean(duplicate), quoteQueued: Boolean(data.quoteRecord),
        cleanupAvailable: Boolean(replacementSummary && replacementSummary.activeOldRows),
        oldRows: replacementSummary ? Number(replacementSummary.totalOld || 0) : 0 };
      operationCache.put(operationKey, JSON.stringify(result), 21600);
      return json_(result);
    } finally {
      registrationLock.releaseLock();
    }
  } catch (error) {
    return json_({ ok: false, error: String(error) });
  }
}

// 제품DB 직접 편집에서는 다른 범위를 다시 쓰지 않습니다. 사용자 편집 직후 setValues가 실행되면
// Google Sheets의 기본 실행취소 기록이 끊길 수 있습니다. 발주서 출력 제품정보 갱신은 저장/API
// 흐름과 아래 명시적 메뉴에서만 실행합니다. 발주서 출력 수량 편집 연동은 기존대로 유지합니다.
function onEdit(e) {
  try {
    const range = e && e.range;
    if (!range) return;
    const editedSheet = range.getSheet();
    if (editedSheet.getName() !== PO_PICKING_SHEET) return;
    const touchesAvailableQuantity = range.getRow() <= editedSheet.getLastRow()
      && range.getLastRow() >= 3 && range.getColumn() <= 13 && range.getLastColumn() >= 13;
    if (touchesAvailableQuantity) refreshVendorOrderFromPicking_(editedSheet.getParent());
  } catch (error) {
    console.error(error);
  }
}


/**
 * 도매꾹용 저장: 재고과다 탭에 모델SKU별로 저장한다.
 * - 시트 1행 머리글 이름으로 열을 찾는다(숨은 열 포함). 값이 있는 열만 쓴다.
 * - 같은 모델SKU 행이 이미 있으면 그 행의 해당 열만 덮어쓰고(현재고 등 운영 열은 그대로), 없으면 헤더 바로 아래(2행)에 새 행을 끼워 넣는다.
 * - 제품DB와 판매중지SKU·실적저조SKU·그 외 재등록SKU·비관리SKU 탭은 읽지도 쓰지도 않는다.
 */
function saveOverstock_(ss, data) {
  const sheet = ss.getSheetByName('재고과다');
  if (!sheet) return json_({ ok: false, error: "구글시트에 '재고과다' 탭이 없습니다." });
  const rows = Array.isArray(data.overstockRows) ? data.overstockRows : [];
  if (!rows.length) return json_({ ok: false, error: '저장할 옵션 행이 없습니다.' });
  const operationId = String(data.operationId || '').trim();
  if (!/^[A-Za-z0-9_-]{12,120}$/.test(operationId)) return json_({ ok: false, error: '등록 작업번호가 올바르지 않습니다.' });
  const operationKey = 'overstock-save:' + operationId;
  const cache = CacheService.getScriptCache();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const cached = cache.get(operationKey);
    if (cached) return json_(JSON.parse(cached));

    const lastColumn = sheet.getLastColumn();
    const headers = sheet.getRange(1, 1, 1, lastColumn).getValues()[0].map(h => String(h || '').trim());
    const col = name => headers.indexOf(name);
    const skuCol = col('모델SKU');
    if (skuCol < 0) return json_({ ok: false, error: "재고과다 탭 1행에서 '모델SKU' 열을 찾지 못했습니다." });
    const imageCol = col('이미지');
    const missingHeaders = [];
    rows.forEach(row => Object.keys(row).forEach(name => {
      if (col(name) < 0 && missingHeaders.indexOf(name) < 0) missingHeaders.push(name);
    }));

    // 같은 파일 이름이 이미 있는 사진은 지우지 않는다(제품DB 이미지 수식이 그 파일을 가리킬 수 있음).
    const imageFormulas = saveProductImages_(data.productImages || [], true);

    const lastRow = sheet.getLastRow();
    const existingSkus = lastRow >= 2 ? sheet.getRange(2, skuCol + 1, lastRow - 1, 1).getValues().map(r => String(r[0] || '').trim()) : [];
    const numberColumns = ['원가(부가세포함)', '쿠팡 판매가', '공급가', '마진', '도매매 판매가', '최저판매준수가격'];
    let added = 0, updated = 0;
    rows.forEach(source => {
      const sku = String(source['모델SKU'] || '').trim();
      if (!sku) throw new Error('모델SKU가 비어 있는 행이 있습니다.');
      const values = Object.assign({}, source);
      const imageName = String(values['이미지'] || '');
      if (imageFormulas[imageName]) values['이미지'] = imageFormulas[imageName]; else delete values['이미지'];
      const found = existingSkus.indexOf(sku);
      let rowNumber;
      if (found >= 0) {
        rowNumber = found + 2;
        updated++;
      } else {
        // 새 행은 맨 아래가 아니라 헤더 바로 아래(2행부터)에 끼워 넣는다. 옵션이 여러 개면 들어온 순서대로 2, 3, 4행.
        rowNumber = 2 + added;
        if (sheet.getLastRow() >= rowNumber) {
          sheet.insertRowBefore(rowNumber);
          // 끼워 넣은 빈 행은 바로 아래(원래 첫 데이터 행)의 서식·행높이를 따라 한다. 값은 복사하지 않는다.
          const below = rowNumber + 1;
          sheet.getRange(below, 1, 1, lastColumn).copyTo(sheet.getRange(rowNumber, 1, 1, lastColumn), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
          sheet.setRowHeight(rowNumber, sheet.getRowHeight(below));
        }
        sheet.getRange(rowNumber, skuCol + 1).setValue(sku);
        existingSkus.splice(rowNumber - 2, 0, sku);
        const stockCol = col('현재고'), inboundCol = col('누적입고');
        if (stockCol >= 0) sheet.getRange(rowNumber, stockCol + 1).setValue(0);
        if (inboundCol >= 0) sheet.getRange(rowNumber, inboundCol + 1).setValue(0);
        added++;
      }
      Object.keys(values).forEach(name => {
        const c = col(name);
        if (c < 0 || c === skuCol) return;
        let v = values[name];
        if (v === '' || v === null || v === undefined) return;
        // 제조국명은 기존 행에 이미 다른 값이 있으면 그 값을 유지한다(비어 있을 때만 채움).
        if (name === '제조국명' && found >= 0 && String(sheet.getRange(rowNumber, c + 1).getValue() || '').trim()) return;
        if (numberColumns.indexOf(name) >= 0) {
          v = number_(v);
          sheet.getRange(rowNumber, c + 1).setNumberFormat('#,##0').setValue(v);
        } else if (name === '도매꾹 판매가') {
          sheet.getRange(rowNumber, c + 1).setNumberFormat('@').setValue(String(v));
        } else {
          sheet.getRange(rowNumber, c + 1).setValue(v);
        }
      });
    });
    const result = { ok: true, saved: rows.length, added: added, updated: updated, missingHeaders: missingHeaders };
    cache.put(operationKey, JSON.stringify(result), 21600);
    return json_(result);
  } finally {
    lock.releaseLock();
  }
}

function upsertProduct_(db, productInputRow, productDbRows) {
  if (!Array.isArray(productInputRow) || !productInputRow.length) return;
  const row = productInputRow.slice(0, PRODUCT_INPUT_HEADERS.length);
  const model = String(row[4] || '').trim();
  if (!model) throw new Error('모델명이 없습니다.');
  const existingModelRows = productDbRowsForModel_(db, model);
  if (existingModelRows.length) {
    updateExistingModelRowsAtomic_(db, model, productDbRows, existingModelRows);
    return;
  }
  replaceDbRowsForModel_(db, model, productDbRows);
}

/**
 * 기존 상품 재저장은 모델SKU를 안정키로 삼아 기존 행을 제자리 갱신한다.
 * 모든 옵션이 정확히 1행씩 대응하는지 먼저 검증한 뒤에만 쓰며, 패키지 행과 운영 열은 보존한다.
 */
function productDbRowsForModel_(db, model) {
  if (!model || db.getLastRow() < 2) return [];
  const range = db.getRange(2, 1, db.getLastRow() - 1, PRODUCT_DB_HEADERS.length);
  const values = range.getValues();
  const formulas = range.getFormulas();
  return values.map((row, index) => ({
    sheetRow: index + 2,
    values: row,
    formulas: formulas[index]
  })).filter(item => String(item.values[dbColumn_('모델명/품번')] || '').trim() === model);
}

function isPackageProductDbRow_(row) {
  const packageValue = String(row[dbColumn_('패키지')] || '').trim();
  const name = String(row[dbColumn_('상품명')] || '').toLowerCase();
  return Boolean(packageValue) || /패키지|랜덤발송|세트/.test(name);
}

/**
 * 옛 모델SKU 표기(mn011589S, mn011589SS, mn011236SG)와 새 표기(mn011589-SI, mn011236-GO)를
 * 같은 옵션으로 비교하기 위한 키. 색상만 붙은 꼬리만 바꿔 읽고 나머지는 그대로 둔다.
 * 정확 일치가 없을 때, 후보가 정확히 1건일 때만 사용한다. (lib/wms/sku-normalize.ts와 같은 규칙)
 */
function legacySkuKey_(sku, model) {
  const text = String(sku == null ? '' : sku).trim().toUpperCase().replace(/\s+/g, '');
  if (!text) return '';
  const modelKey = String(model == null ? '' : model).trim().toUpperCase().replace(/\s+/g, '');
  let base = '';
  let tail = '';
  if (modelKey && text.indexOf(modelKey) === 0) { base = modelKey; tail = text.slice(modelKey.length); }
  else if (text.indexOf('-') >= 0) { base = text.slice(0, text.indexOf('-')); tail = text.slice(text.indexOf('-') + 1); }
  else {
    const match = text.match(/^([A-Z]+\d+)(.*)$/);
    if (!match) return text;
    base = match[1]; tail = match[2];
  }
  tail = tail.replace(/^[-_]/, '');
  const legacy = { S: 'SI', SS: 'SI', SI: 'SI', SG: 'GO', GO: 'GO' };
  tail = legacy[tail] || tail;
  return tail ? base + '-' + tail : base;
}

function updateExistingModelRowsAtomic_(db, model, newRows, existingItems) {
  assertUniqueProductKeys_(newRows, '기존상품 갱신 옵션');
  if (!Array.isArray(newRows) || !newRows.length) throw new Error(model + ': 저장할 옵션이 없습니다. 기존 행은 변경하지 않았습니다.');
  const modelSkuColumn = dbColumn_('모델SKU');
  const protectedNames = ['현재상태','창고번호','창고재고','누적입고','미입고','최근발주일','최근입고일',
    '이전쿠팡공급가','최근쿠팡공급가','공급가차이','공급가확인','SKU ID','바코드',
    '제품링크','노출상품ID','옵션ID','쿠팡 노출가','쿠팡재고','기본순서','패키지','제조국명','이미지',
    '원가(부가세포함)','쿠팡 판매가','공급가','마진'];
  const existingBasic = existingItems.filter(item => !isPackageProductDbRow_(item.values));
  const byModelSku = {};
  existingBasic.forEach(item => {
    const key = String(item.values[modelSkuColumn] || '').trim().toUpperCase();
    if (key) (byModelSku[key] || (byModelSku[key] = [])).push(item);
  });
  const prepared = newRows.map(source => {
    const next = source.slice(0, PRODUCT_DB_HEADERS.length);
    while (next.length < PRODUCT_DB_HEADERS.length) next.push('');
    if (isPackageProductDbRow_(next)) throw new Error(model + ': 패키지/랜덤발송/세트 행은 기본 옵션 갱신에 포함할 수 없습니다.');
    const key = String(next[modelSkuColumn] || '').trim().toUpperCase();
    let matches = key ? (byModelSku[key] || []) : [];
    let legacyMatched = false;
    if (key && !matches.length) {
      // 기존 행이 옛 표기(mn011236SG)로 남아 있으면 같은 옵션 1행만 연결한다.
      const legacyKey = legacySkuKey_(key, model);
      const legacy = existingBasic.filter(item => legacySkuKey_(item.values[modelSkuColumn], model) === legacyKey);
      if (legacy.length === 1) { matches = legacy; legacyMatched = true; }
    }
    if (matches.length !== 1) throw new Error(model + ' / ' + (key || '(빈 모델SKU)') + ': 대상 행이 ' + matches.length + '건입니다. 기존 행은 변경하지 않았습니다.');
    const old = matches[0];
    // 쿠팡에 이미 옛 표기로 등록된 상품이므로 기존 모델SKU는 바꾸지 않는다.
    if (legacyMatched) next[modelSkuColumn] = old.formulas[modelSkuColumn] || old.values[modelSkuColumn];
    protectedNames.forEach(name => {
      const column = dbColumn_(name);
      next[column] = old.formulas[column] || old.values[column];
    });
    const changes = [];
    next.forEach((value, column) => {
      if (protectedNames.indexOf(PRODUCT_DB_HEADERS[column]) >= 0) return;
      const previous = old.formulas[column] || old.values[column];
      if (String(previous == null ? '' : previous) !== String(value == null ? '' : value)) {
        changes.push({ column: column + 1, before: previous, after: value });
      }
    });
    return { sheetRow: old.sheetRow, values: next, changes: changes };
  });
  if (prepared.length !== existingBasic.length) {
    throw new Error(model + ': 기존 기본 옵션 ' + existingBasic.length + '개와 새 옵션 ' + prepared.length + '개가 다릅니다. 부분 저장하지 않았습니다.');
  }
  const targetRows = {};
  prepared.forEach(item => {
    if (targetRows[item.sheetRow]) throw new Error(model + ': 같은 행에 옵션이 중복 매칭됐습니다. 기존 행은 변경하지 않았습니다.');
    targetRows[item.sheetRow] = true;
  });
  const lock = LockService.getDocumentLock();
  lock.waitLock(30000);
  const snapshots = prepared.map(item => ({
    sheetRow: item.sheetRow,
    values: db.getRange(item.sheetRow, 1, 1, PRODUCT_DB_HEADERS.length).getValues()[0],
    changes: item.changes
  }));
  try {
    prepared.forEach(item => item.changes.forEach(change => {
      db.getRange(item.sheetRow, change.column).setValue(change.after);
    }));
    SpreadsheetApp.flush();
  } catch (error) {
    snapshots.forEach(item => item.changes.forEach(change => {
      db.getRange(item.sheetRow, change.column).setValue(change.before);
    }));
    SpreadsheetApp.flush();
    throw new Error(model + ': 옵션 일괄 저장 중 오류가 발생해 모든 대상 행을 복원했습니다. ' + String(error));
  } finally {
    lock.releaseLock();
  }
}

function replaceDbRowsForModel_(db, model, newRows) {
  assertUniqueProductKeys_(newRows, '새 등록 옵션');
  assertNoExistingProductKeyCollisions_(db, newRows);
  const isReplacement = Boolean(newRows && newRows.replacementSummary);
  const existing = productDbRowsForModel_(db, model);
  if (existing.length) throw new Error(model + ': 이미 존재하는 모델은 행 삭제·재생성할 수 없습니다. 모델SKU 1:1 부분 갱신을 사용해주세요.');
  if (!Array.isArray(newRows) || !newRows.length) return;

  // 방금 저장한 모델은 항상 제품DB 2행부터 보이도록 가장 높은 안전 정렬값을 부여합니다.
  const newOrder = 8000000000000000 + Date.now();
  const orderColumn = dbColumn_('기본순서');
  const rows = newRows.map(source => {
    const row = source.slice(0, PRODUCT_DB_HEADERS.length);
    while (row.length < PRODUCT_DB_HEADERS.length) row.push('');
    const replacementPending = isReplacement || String(row[dbColumn_('현재상태')] || '').indexOf('기존상품승인대기') >= 0;
    if (!String(row[dbColumn_('SKU ID')] || '').trim() && !String(row[dbColumn_('현재상태')] || '').trim()) {
      row[dbColumn_('현재상태')] = replacementPending ? '기존상품승인대기' : '신상승인대기';
    }
    if (replacementPending) row[orderColumn] = newOrder;
    else if (!number_(row[orderColumn])) row[orderColumn] = newOrder;
    row[dbColumn_('마진')] = number_(row[dbColumn_('공급가')]) - number_(row[dbColumn_('원가(부가세포함)')]);
    return row;
  });

  const startRow = db.getLastRow() + 1;
  db.getRange(startRow, 1, rows.length, PRODUCT_DB_HEADERS.length).setValues(rows);
  db.getRange(startRow, dbColumn_('원가(부가세포함)') + 1, rows.length, 4).setNumberFormat('#,##0');
  db.getRange(startRow, dbColumn_('마진') + 1, rows.length, 1).setNumberFormat('#,##0');
  for (let row = startRow; row < startRow + rows.length; row++) db.setRowHeight(row, 82);
  // 새로 등록한 상품은 끝에 붙인 뒤 행 전체(서식·수식·행높이 포함)를 2행으로 옮겨 바로 맨 위에 보이게 합니다.
  if (startRow > 2) db.moveRows(db.getRange(startRow, 1, rows.length, 1), 2);
  // 2026-10-21: 같은 모델명/품번의 기존 행(재등록 전 옛 SKU 등)도 새 행 바로 아래로 옮겨 모델끼리 붙입니다.
  moveSameModelRowsBelow_(db, model, 2 + rows.length, newOrder);
  formatProductDb_(db);
}

/**
 * 같은 모델명/품번 행을 지정한 행 바로 아래로 모은다(2026-10-21 사용자 요청: 상품명이 달라도 같은 모델끼리 붙게).
 * 행 전체(서식·수식·행높이)를 옮기고, 이후 기본순서 정렬에서도 함께 있도록 기본순서를 새 행과 같게 맞춘다.
 */
function moveSameModelRowsBelow_(db, model, destinationRow, order) {
  const key = String(model || '').trim().toLowerCase();
  if (!key) return 0;
  const modelColumn = dbColumn_('모델명/품번');
  const orderColumn = dbColumn_('기본순서');
  let destination = destinationRow;
  let moved = 0;
  // 아래에서 위로 옮기면 그 사이 행만 한 칸씩 밀리므로, 위에서부터 찾은 순서대로 옮기면 원래 순서가 유지됩니다.
  for (;;) {
    const lastRow = db.getLastRow();
    if (destination > lastRow) break;
    const models = db.getRange(destination, modelColumn + 1, lastRow - destination + 1, 1).getDisplayValues().flat();
    const offset = models.findIndex(value => String(value || '').trim().toLowerCase() === key);
    if (offset < 0) break;
    const sourceRow = destination + offset;
    if (sourceRow !== destination) db.moveRows(db.getRange(sourceRow, 1, 1, 1), destination);
    if (order) db.getRange(destination, orderColumn + 1).setValue(order);
    destination++;
    moved++;
  }
  return moved;
}

/**
 * 2026-11-11: 같은 모델의 모델SKU(대문자)를 모든 탭에서 모은다.
 * 제품DB + 재등록 목록 탭(판매중지SKU·실적저조SKU·그 외 재등록SKU) + 비관리SKU. 시트는 바꾸지 않는다.
 */
function existingModelSkuKeys_(ss, db, model) {
  const wanted = String(model || '').trim().toLowerCase();
  const keys = [];
  if (!wanted) return keys;
  const sheets = [db].concat(REREGISTRATION_SOURCE_TABS_.concat(['비관리SKU']).map(name => ss.getSheetByName(name)).filter(Boolean));
  sheets.forEach(sheet => {
    if (sheet.getLastRow() < 2) return;
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0].map(value => String(value || '').trim());
    const modelAt = headers.indexOf('모델명/품번');
    const skuAt = headers.indexOf('모델SKU');
    if (modelAt < 0 || skuAt < 0) return;
    const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getDisplayValues();
    values.forEach(row => {
      if (String(row[modelAt] || '').trim().toLowerCase() !== wanted) return;
      const key = String(row[skuAt] || '').trim().toUpperCase();
      if (key && keys.indexOf(key) < 0) keys.push(key);
    });
  });
  return keys;
}

/**
 * 2026-11-11: 기존 모델에 컬러만 추가 등록한다.
 * - 기존 행(제품DB·재등록 목록 탭·비관리SKU)은 읽기만 하고 절대 바꾸지 않는다.
 * - 어느 탭에도 없는 모델SKU(옛 표기 S·SS·SG 포함 비교)만 제품DB에 새 행으로 붙인다(현재상태 '신상승인대기').
 * - 새 행은 같은 모델 기존 행 바로 아래에 둔다. 새로 붙일 줄이 하나도 없으면 아무것도 바꾸지 않고 오류로 알린다.
 */
function addColorsToExistingModel_(ss, db, model, data) {
  if (!model) throw new Error('모델명이 없습니다.');
  const existing = existingModelSkuKeys_(ss, db, model);
  if (!existing.length) throw new Error(model + ': 기존 모델을 찾지 못했습니다. 새 모델은 일반 신상 등록으로 저장해주세요.');
  // 기존 모델명과 대소문자까지 같아야 같은 모델로 붙일 수 있다(다르면 모델 행이 따로 갈라진다).
  const modelColumn = dbColumn_('모델명/품번');
  if (dbMatrix_(db).some(row => {
    const name = String(row[modelColumn] || '').trim();
    return name && name !== model && name.toLowerCase() === model.toLowerCase();
  })) throw new Error(model + ': 기존 모델명과 대소문자까지 정확히 같아야 컬러를 추가할 수 있습니다.');
  const skuColumn = dbColumn_('모델SKU');
  const exact = {};
  const legacy = {};
  existing.forEach(key => { exact[key] = true; legacy[legacySkuKey_(key, model)] = true; });
  const incoming = (Array.isArray(data.productDbRows) ? data.productDbRows : []).map(source => {
    const row = source.slice(0, PRODUCT_DB_HEADERS.length);
    while (row.length < PRODUCT_DB_HEADERS.length) row.push('');
    return row;
  });
  const skipped = [];
  const fresh = incoming.filter(row => {
    const key = String(row[skuColumn] || '').trim().toUpperCase();
    if (!key) return false;
    if (exact[key] || legacy[legacySkuKey_(key, model)]) { skipped.push(key); return false; }
    return true;
  });
  if (!fresh.length) throw new Error(model + ': 추가할 새 컬러(모델SKU)가 없습니다. 입력한 옵션이 모두 이미 등록되어 있어 제품DB는 변경하지 않았습니다.');
  assertUniqueProductKeys_(fresh, '컬러 추가 옵션');
  assertNoExistingProductKeyCollisions_(db, fresh);

  const imageColumn = dbColumn_('이미지');
  const wantedImages = {};
  fresh.forEach(row => { wantedImages[String(row[imageColumn] || '').trim()] = true; });
  const images = (Array.isArray(data.productImages) ? data.productImages : []).filter(item => wantedImages[String(item.filename || '').trim()]);
  // 새 SKU 파일명이라 기존 이미지를 지울 일이 없다. true = 같은 이름 파일이 있어도 지우지 않는다.
  const imageFormulas = saveProductImages_(images, true);

  const orderColumn = dbColumn_('기본순서');
  const existingRows = productDbRowsForModel_(db, model);
  const sameOrder = existingRows.length ? number_(existingRows[0].values[orderColumn]) : 0;
  const newOrder = sameOrder || (8000000000000000 + Date.now());
  fresh.forEach(row => {
    const filename = String(row[imageColumn] || '').trim();
    if (imageFormulas[filename]) row[imageColumn] = imageFormulas[filename];
    if (!String(row[dbColumn_('SKU ID')] || '').trim() && !String(row[dbColumn_('현재상태')] || '').trim()) row[dbColumn_('현재상태')] = '신상승인대기';
    row[orderColumn] = newOrder;
    row[dbColumn_('마진')] = number_(row[dbColumn_('공급가')]) - number_(row[dbColumn_('원가(부가세포함)')]);
  });

  backupProductDbSheet_(ss, db, '컬러추가');
  const startRow = db.getLastRow() + 1;
  db.getRange(startRow, 1, fresh.length, PRODUCT_DB_HEADERS.length).setValues(fresh);
  db.getRange(startRow, dbColumn_('원가(부가세포함)') + 1, fresh.length, 4).setNumberFormat('#,##0');
  db.getRange(startRow, dbColumn_('마진') + 1, fresh.length, 1).setNumberFormat('#,##0');
  for (let row = startRow; row < startRow + fresh.length; row++) db.setRowHeight(row, 82);
  // 같은 모델 기존 행이 제품DB에 있으면 그 바로 아래로, 없으면(재등록 탭에만 있는 모델) 새 모델처럼 맨 위로 옮긴다.
  const destination = existingRows.length ? existingRows[existingRows.length - 1].sheetRow + 1 : 2;
  if (startRow > destination) db.moveRows(db.getRange(startRow, 1, fresh.length, 1), destination);
  formatProductDb_(db);
  return {
    added: fresh.length,
    skippedExisting: skipped.length,
    addedSkus: fresh.map(row => String(row[skuColumn] || '').trim()),
    registrationStage: { updatedRows: fresh.length, status: '신상승인대기' }
  };
}

function replacementOptionKey_(row) {
  return normalizeSkuMatchText_(row[dbColumn_('색상')]) + '|' + normalizeSkuMatchText_(row[dbColumn_('주얼리사이즈')]);
}

function replacementSkuSuffix_(row) {
  const model = normalizeSkuMatchText_(row[dbColumn_('모델명/품번')]);
  const modelSku = normalizeSkuMatchText_(row[dbColumn_('모델SKU')]);
  return model && modelSku.indexOf(model) === 0 ? modelSku.slice(model.length) : modelSku.replace(/^.*?-/, '');
}

function replacementDigits_(value) {
  return String(value || '').replace(/[^0-9]/g, '');
}

/** 숫자/문자/쉼표 형식이 달라도 같은 SKU ID로 비교합니다. */
function normalizeSkuId_(value) {
  const text = String(value == null ? '' : value).trim().replace(/^'/, '').replace(/[\s,]/g, '');
  return text.replace(/\.0+$/, '');
}

function replacementColorCode_(value) {
  const text = normalizeSkuMatchText_(value);
  if (text.indexOf('로즈') >= 0 || /rg/.test(text)) return 'RG';
  if (text.indexOf('골드') >= 0 || /gold|go/.test(text)) return 'GO';
  if (text.indexOf('실버') >= 0 || /silver|si/.test(text)) return 'SI';
  if (text.indexOf('블랙') >= 0 || /black|bk/.test(text)) return 'BK';
  if (text.indexOf('화이트') >= 0 || /white|wh/.test(text)) return 'WH';
  return '';
}

function mergeReplacementRows_(newRows, oldRows, forceSequentialFallback) {
  const available = oldRows.slice();
  const allowSequentialFallback = Boolean(forceSequentialFallback) || available.length === newRows.length;
  let matchedOptions = 0;
  let forcedMatches = 0;
  const prepared = (Array.isArray(newRows) ? newRows : []).map(source => {
    const row = source.slice(0, PRODUCT_DB_HEADERS.length);
    while (row.length < PRODUCT_DB_HEADERS.length) row.push('');
    const newColor = normalizeSkuMatchText_(row[dbColumn_('색상')]);
    const newSize = normalizeSkuMatchText_(row[dbColumn_('주얼리사이즈')]);
    const newSuffix = replacementSkuSuffix_(row);
    let bestIndex = -1;
    let bestScore = -1;
    available.forEach((old, index) => {
      const oldColor = normalizeSkuMatchText_(old[dbColumn_('색상')]);
      const oldSize = normalizeSkuMatchText_(old[dbColumn_('주얼리사이즈')]);
      const oldSuffix = replacementSkuSuffix_(old);
      let score = 0;
      if (newSuffix && oldSuffix && newSuffix === oldSuffix) score += 120;
      if (newColor && oldColor && newColor === oldColor) score += 45;
      else if (newColor && oldColor && (newColor.indexOf(oldColor) >= 0 || oldColor.indexOf(newColor) >= 0)) score += 30;
      const newColorCode = replacementColorCode_(newColor + newSuffix);
      const oldColorCode = replacementColorCode_(oldColor + oldSuffix);
      if (newColorCode && oldColorCode && newColorCode === oldColorCode) score += 35;
      if (newSize && oldSize && newSize === oldSize) score += 45;
      else {
        const newSizeNumber = replacementDigits_(newSize || newSuffix);
        const oldSizeNumber = replacementDigits_(oldSize || oldSuffix);
        if (newSizeNumber && oldSizeNumber && newSizeNumber === oldSizeNumber) score += 40;
      }
      if (score > bestScore) { bestScore = score; bestIndex = index; }
    });
    if (bestScore <= 0 && !allowSequentialFallback) bestIndex = -1;
    if (bestScore <= 0 && allowSequentialFallback && available.length) { bestIndex = 0; forcedMatches++; }
    const old = bestIndex >= 0 ? available.splice(bestIndex, 1)[0] : null;
    if (old) {
      matchedOptions++;
      ['창고재고','누적입고','미입고','최근발주일','창고번호','현재상태','패키지','제조국명'].forEach(name => {
        const column = dbColumn_(name);
        if (String(old[column] == null ? '' : old[column]).trim()) row[column] = old[column];
      });
    }
    row[dbColumn_('SKU ID')] = '';
    row[dbColumn_('바코드')] = '';
    row[dbColumn_('노출상품ID')] = '';
    row[dbColumn_('옵션ID')] = '';
    row[dbColumn_('쿠팡 노출가')] = '';
    row[dbColumn_('쿠팡재고')] = '';
    row[dbColumn_('발주가능상태')] = '';
    row[dbColumn_('현재상태')] = '기존상품승인대기';
    return row;
  });
  return { rows: prepared, matchedOptions: matchedOptions, forcedMatches: forcedMatches,
    unmatchedNew: Math.max(0, prepared.length - matchedOptions), unmatchedOld: Math.max(0, oldRows.length - matchedOptions) };
}

/** 과거/현재 열 순서로 보관된 SKU 교체이력을 현재 제품DB 열 순서로 복원합니다. */
function archivedProductDbRow_(parsed) {
  let headers = null;
  let values = null;
  if (parsed && !Array.isArray(parsed) && Array.isArray(parsed.headers) && Array.isArray(parsed.values)) {
    headers = parsed.headers;
    values = parsed.values;
  } else if (Array.isArray(parsed)) {
    headers = LEGACY_PRODUCT_DB_HEADERS;
    values = parsed;
  }
  if (!headers || !values) return null;
  const map = {};
  headers.forEach((header, index) => { map[String(header || '')] = values[index]; });
  return PRODUCT_DB_HEADERS.map(header => {
    const value = header === '현재상태' && map[header] == null ? map['SKU매칭상태'] : map[header];
    return value == null ? '' : value;
  });
}

function replacementRowsFromHistory_(ss, legacySku, newModel) {
  const sheet = ss.getSheetByName(SKU_REPLACEMENT_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, Math.min(sheet.getLastColumn(), SKU_REPLACEMENT_HEADERS.length)).getValues();
  let anchor = -1;
  for (let index = values.length - 1; index >= 0; index--) {
    if (normalizeSkuId_(values[index][3]) === normalizeSkuId_(legacySku) && String(values[index][2] || '').trim() === String(newModel || '').trim()) { anchor = index; break; }
  }
  if (anchor < 0) {
    for (let index = values.length - 1; index >= 0; index--) {
      if (normalizeSkuId_(values[index][3]) === normalizeSkuId_(legacySku)) { anchor = index; break; }
    }
  }
  if (anchor < 0) return [];
  const batch = String(values[anchor][7] || '').trim();
  const oldModel = String(values[anchor][1] || '').trim();
  const archivedNewModel = String(values[anchor][2] || '').trim();
  let selected = [];
  if (batch) selected = values.filter(row => String(row[7] || '').trim() === batch);
  else {
    let start = anchor;
    let end = anchor;
    while (start > 0 && String(values[start - 1][1] || '').trim() === oldModel && String(values[start - 1][2] || '').trim() === archivedNewModel) start--;
    while (end + 1 < values.length && String(values[end + 1][1] || '').trim() === oldModel && String(values[end + 1][2] || '').trim() === archivedNewModel) end++;
    selected = values.slice(start, end + 1);
  }
  return selected.map(historyRow => {
    if (historyRow[8]) {
      try {
        const parsed = JSON.parse(String(historyRow[8]));
        const restored = archivedProductDbRow_(parsed);
        if (restored) return restored;
      } catch (error) { /* legacy history below */ }
    }
    const row = new Array(PRODUCT_DB_HEADERS.length).fill('');
    row[dbColumn_('모델명/품번')] = oldModel;
    row[dbColumn_('SKU ID')] = String(historyRow[3] || '');
    row[dbColumn_('바코드')] = String(historyRow[4] || '');
    row[dbColumn_('창고번호')] = String(historyRow[5] || '');
    return row;
  });
}

/** 구 SKU는 조회·이력용으로만 보관하고 활성 제품DB에서는 제거합니다. */
function prepareReplacementRows_(ss, db, legacySku, newModel, newRows, forceLegacyOptions) {
  const wantedSku = normalizeSkuId_(legacySku);
  if (!wantedSku) return newRows;
  const rowCount = Math.max(0, db.getLastRow() - 1);
  if (!rowCount) throw new Error('기존 SKU ID를 제품DB에서 찾을 수 없습니다: ' + wantedSku);
  const range = db.getRange(2, 1, rowCount, PRODUCT_DB_HEADERS.length);
  const values = range.getValues();
  const formulas = range.getFormulas();
  const displays = range.getDisplayValues();
  const skuColumn = dbColumn_('SKU ID');
  const barcodeColumn = dbColumn_('바코드');
  const warehouseColumn = dbColumn_('창고번호');
  const anchorIndex = displays.findIndex(row => normalizeSkuId_(row[skuColumn]) === wantedSku);
  if (anchorIndex < 0) {
    const historyRows = replacementRowsFromHistory_(ss, wantedSku, newModel);
    if (!historyRows.length) throw new Error('기존 SKU ID를 제품DB와 SKU교체이력에서 찾을 수 없습니다: ' + wantedSku);
    const recovered = mergeReplacementRows_(newRows, historyRows, forceLegacyOptions);
    if (!recovered.matchedOptions) throw new Error('SKU교체이력은 찾았지만 새 옵션과 연결할 수 없습니다. [기존 ' + historyRows.length + '개 / 새 ' + newRows.length + '개]');
    recovered.rows.replacementSummary = { oldModel: String(historyRows[0][dbColumn_('모델명/품번')] || ''), matchedOptions: recovered.matchedOptions, totalOld: historyRows.length, recoveredFromHistory: true,
      forcedFallback: recovered.forcedMatches > 0, unmatchedNew: recovered.unmatchedNew, unmatchedOld: recovered.unmatchedOld,
      warehouses: [...new Set(recovered.rows.map(row => String(row[dbColumn_('창고번호')] || '').trim()).filter(Boolean))] };
    return recovered.rows;
  }
  const oldModel = String(values[anchorIndex][dbColumn_('모델명/품번')] || '').trim();
  if (!oldModel) throw new Error('기존 SKU의 모델명을 확인할 수 없습니다.');

  const oldRows = [];
  values.forEach((valueRow, index) => {
    if (String(valueRow[dbColumn_('모델명/품번')] || '').trim() !== oldModel) return;
    if (!String(displays[index][skuColumn] || '').trim()) return;
    const row = valueRow.map((value, column) => formulas[index][column] || value);
    row[skuColumn] = displays[index][skuColumn];
    row[barcodeColumn] = displays[index][barcodeColumn];
    row[warehouseColumn] = displays[index][warehouseColumn];
    oldRows.push(row);
  });

  const merged = mergeReplacementRows_(newRows, oldRows, forceLegacyOptions);
  const prepared = merged.rows;
  const matchedOptions = merged.matchedOptions;
  if (!matchedOptions) throw new Error('기존 SKU는 찾았지만 색상·사이즈 옵션을 연결하지 못했습니다. 기존 행은 변경하지 않았습니다. [기존 ' + oldRows.length + '개 / 새 ' + newRows.length + '개]');

  const history = getOrCreateSheet_(ss, SKU_REPLACEMENT_SHEET);
  syncHeaders_(history, SKU_REPLACEMENT_HEADERS);
  history.hideSheet();
  const replacementBatch = Utilities.getUuid();
  const pendingSnapshot = JSON.stringify({ headers: PRODUCT_DB_HEADERS, rows: (Array.isArray(newRows) ? newRows : []).map(row => row.slice(0, PRODUCT_DB_HEADERS.length)) });
  const historyRows = oldRows.map(row => [new Date(),oldModel,newModel,String(row[skuColumn] || ''),String(row[barcodeColumn] || ''),String(row[warehouseColumn] || ''),'구 SKU 사용금지 · 새 SKU 대기',replacementBatch,JSON.stringify({ headers: PRODUCT_DB_HEADERS, values: row }),pendingSnapshot]);
  if (historyRows.length) history.getRange(history.getLastRow() + 1, 1, historyRows.length, SKU_REPLACEMENT_HEADERS.length).setValues(historyRows);
  prepared.replacementSummary = { oldModel: oldModel, matchedOptions: matchedOptions, totalOld: oldRows.length,
    activeOldRows: true,
    forcedFallback: merged.forcedMatches > 0, unmatchedNew: merged.unmatchedNew, unmatchedOld: merged.unmatchedOld,
    warehouses: [...new Set(prepared.map(row => String(row[dbColumn_('창고번호')] || '').trim()).filter(Boolean))] };
  return prepared;
}

function linkExistingReplacement_(ss, db, newModel, legacySku, forceLegacyOptions, requestedRows) {
  const model = String(newModel || '').trim();
  if (!model) return json_({ ok: false, error: '현재 새 모델명을 입력해주세요.' });
  if (!String(legacySku || '').trim()) return json_({ ok: false, error: '기존 대표 SKU ID를 입력해주세요.' });
  const currentRows = Array.isArray(requestedRows) && requestedRows.length
    ? requestedRows.map(row => row.slice(0, PRODUCT_DB_HEADERS.length)) : [];
  if (!currentRows.length) {
    const rowCount = Math.max(0, db.getLastRow() - 1);
    if (!rowCount) return json_({ ok: false, error: '제품DB에 연결할 새 모델 행이 없습니다.' });
    const range = db.getRange(2, 1, rowCount, PRODUCT_DB_HEADERS.length);
    const values = range.getValues();
    const formulas = range.getFormulas();
    values.forEach((row, index) => {
      if (String(row[dbColumn_('모델명/품번')] || '').trim() !== model) return;
      const sku = String(row[dbColumn_('SKU ID')] || '').trim();
      const status = String(row[dbColumn_('현재상태')] || '').trim();
      if (sku && status !== '기존상품승인대기') return;
      currentRows.push(row.map((value, column) => formulas[index][column] || value));
    });
  }
  if (!currentRows.length) return json_({ ok: false, error: model + '의 새 등록행을 제품DB에서 찾을 수 없습니다.' });
  const prepared = prepareReplacementRows_(ss, db, legacySku, model, currentRows, forceLegacyOptions);
  const summary = prepared.replacementSummary || {};
  const existing = productDbRowsForModel_(db, model);
  if (existing.length) updateExistingModelRowsAtomic_(db, model, prepared, existing);
  else replaceDbRowsForModel_(db, model, prepared);
  refreshPurchasePrintProductLinks_(ss, db);
  return json_({ ok: true, linked: true, model: model, matchedOptions: summary.matchedOptions || 0, oldRows: summary.totalOld || 0,
    warehouses: summary.warehouses || [], recoveredFromHistory: Boolean(summary.recoveredFromHistory),
    forcedFallback: Boolean(summary.forcedFallback), unmatchedNew: summary.unmatchedNew || 0, unmatchedOld: summary.unmatchedOld || 0,
    cleanupAvailable: Boolean(summary.activeOldRows), oldModel: String(summary.oldModel || '') });
}

/** 이관 결과를 사용자가 확인한 뒤 구 모델의 활성 행만 삭제합니다. */
function deleteReplacementLegacyRows_(ss, db, newModel, legacySku, confirmed) {
  if (!confirmed) return json_({ ok: false, error: '기존행 삭제는 최종 확인을 누른 경우에만 실행됩니다.' });
  const model = String(newModel || '').trim();
  const wantedSku = normalizeSkuId_(legacySku);
  if (!model || !wantedSku) return json_({ ok: false, error: '새 모델명과 기존 대표 SKU ID가 필요합니다.' });
  const historyRows = replacementRowsFromHistory_(ss, wantedSku, model);
  if (!historyRows.length) return json_({ ok: false, error: '삭제할 기존 상품의 이관 이력을 찾지 못했습니다.' });
  const oldModel = String(historyRows[0][dbColumn_('모델명/품번')] || '').trim();
  if (!oldModel) return json_({ ok: false, error: '기존 모델명을 확인할 수 없습니다.' });
  const skuColumn = dbColumn_('SKU ID');
  const legacySkus = {};
  historyRows.forEach(row => { const sku = normalizeSkuId_(row[skuColumn]); if (sku) legacySkus[sku] = true; });
  const rows = dbMatrix_(db);
  const kept = rows.filter(row => !legacySkus[normalizeSkuId_(row[skuColumn])]);
  const deleted = rows.length - kept.length;
  if (deleted) writeDbMatrix_(db, kept);
  markReplacementHistoryStatus_(ss, wantedSku, model, '이관 완료 · 기존행 삭제');
  refreshPurchasePrintProductLinks_(ss, db);
  return json_({ ok: true, deleted: deleted, oldModel: oldModel });
}

/** 잘못 누른 SKU 연결을 취소하고 교체이력의 기존 제품DB 행을 복원합니다. */
function undoReplacementLink_(ss, db, model, legacySku) {
  const wantedModel = String(model || '').trim();
  const wantedSku = normalizeSkuId_(legacySku);
  if (!wantedModel) return json_({ ok: false, error: '복원할 모델명이 필요합니다.' });
  const blockedReason = replacementUndoBlockedReason_(ss, wantedModel, wantedSku);
  if (blockedReason) return json_({ ok: false, error: blockedReason });
  const history = ss.getSheetByName(SKU_REPLACEMENT_SHEET);
  if (!history || history.getLastRow() < 2) return json_({ ok: false, error: 'SKU 교체이력이 없습니다.' });
  const values = history.getRange(2, 1, history.getLastRow() - 1, SKU_REPLACEMENT_HEADERS.length).getValues();
  const candidates = values.map((row, index) => ({ row: row, index: index }))
    .filter(item => {
      const oldModel = String(item.row[1] || '').trim();
      const newModel = String(item.row[2] || '').trim();
      const oldSku = normalizeSkuId_(item.row[3]);
      return (oldModel === wantedModel || newModel === wantedModel) && (!wantedSku || oldSku === wantedSku);
    });
  if (!candidates.length) return json_({ ok: false, error: wantedModel + '의 복원 이력을 찾지 못했습니다.' });
  const latest = candidates[candidates.length - 1];
  const batchId = String(latest.row[7] || '').trim();
  const batch = candidates.filter(item => batchId ? String(item.row[7] || '').trim() === batchId : item.index === latest.index);
  const restoredRows = batch.map(item => {
    if (item.row[8]) {
      try { return archivedProductDbRow_(JSON.parse(String(item.row[8]))); } catch (error) { /* fallback below */ }
    }
    return replacementRowsFromHistory_(ss, normalizeSkuId_(item.row[3]), String(item.row[2] || ''))[0] || null;
  }).filter(Boolean);
  if (!restoredRows.length) return json_({ ok: false, error: '교체이력에서 기존행 전체정보를 복원하지 못했습니다.' });
  let originalPendingRows = [];
  if (latest.row[9]) {
    try {
      const pendingArchive = JSON.parse(String(latest.row[9]));
      const archivedHeaders = Array.isArray(pendingArchive.headers) ? pendingArchive.headers : PRODUCT_DB_HEADERS;
      originalPendingRows = (Array.isArray(pendingArchive.rows) ? pendingArchive.rows : []).map(values => archivedProductDbRow_({ headers: archivedHeaders, values: values })).filter(Boolean);
    } catch (error) { /* 예전 이력은 현재 대기행을 그대로 보존합니다. */ }
  }
  const newModel = String(latest.row[2] || '').trim();
  const modelColumn = dbColumn_('모델명/품번');
  const skuColumn = dbColumn_('SKU ID');
  const restoredSkuSet = {};
  restoredRows.forEach(row => { const sku = normalizeSkuId_(row[skuColumn]); if (sku) restoredSkuSet[sku] = true; });
  const kept = dbMatrix_(db).filter(row => {
    const rowSku = normalizeSkuId_(row[skuColumn]);
    if (restoredSkuSet[rowSku]) return false;
    if (originalPendingRows.length && String(row[modelColumn] || '').trim() === newModel && !rowSku) return false;
    return true;
  });
  writeDbMatrix_(db, kept.concat(restoredRows, originalPendingRows));
  batch.forEach(item => history.getRange(item.index + 2, 7).setValue('연결 취소 · 기존행 복원'));
  refreshPurchasePrintProductLinks_(ss, db);
  return json_({ ok: true, model: wantedModel, restored: restoredRows.length, pendingRestored: originalPendingRows.length });
}

function markReplacementHistoryStatus_(ss, legacySku, newModel, status) {
  const history = ss.getSheetByName(SKU_REPLACEMENT_SHEET);
  if (!history || history.getLastRow() < 2) return;
  const values = history.getRange(2, 1, history.getLastRow() - 1, SKU_REPLACEMENT_HEADERS.length).getDisplayValues();
  let batchId = '';
  for (let index = values.length - 1; index >= 0; index--) {
    if (['동일모델재등록','재등록중복정리'].includes(String(values[index][6] || '').trim())) continue;
    if (normalizeSkuId_(values[index][3]) === normalizeSkuId_(legacySku) && String(values[index][2] || '').trim() === String(newModel || '').trim()) {
      batchId = String(values[index][7] || '').trim();
      break;
    }
  }
  if (!batchId) return;
  values.forEach((row, index) => {
    if (['동일모델재등록','재등록중복정리'].includes(String(row[6] || '').trim())) return;
    if (String(row[7] || '').trim() === batchId) history.getRange(index + 2, 7).setValue(status);
  });
}

function buildDbRowsFromInput_(inputRow) {
  const supplier = String(inputRow[1] || '');
  const gender = String(inputRow[2] || '');
  const category = String(inputRow[3] || '');
  const model = String(inputRow[4] || '');
  const title = String(inputRow[5] || '');
  const colors = [...new Set(splitList_(inputRow[6]))];
  const sizes = [...new Set(splitList_(inputRow[7]))];
  const cost = number_(inputRow[8]);
  const sale = number_(inputRow[9]);
  const dimension = String(inputRow[10] || '');
  const warehouse = String(inputRow[11] || '').trim();
  const supply = Math.round(sale * 0.58);
  // 2026-12-11: 사이즈 옵션이 실제로 여러 개일 때만 모델SKU에 사이즈 숫자를 붙인다.
  const useSize = sizes.length >= 2;
  const sizeCodes = sizeOptionCodes_(sizes);
  const rows = [];
  colors.forEach(color => {
    const code = colorCode_(color);
    if (!code) throw new Error(`색상 '${color}'의 영문 약자가 없습니다. 사이트 3번 기본정보에서 약자를 지정해 주세요(한글은 모델SKU에 쓸 수 없음).`);
    const rowSizes = useSize && sizes.length ? sizes : [sizes[0] || 'Free'];
    rowSizes.forEach((size, sizeIndex) => {
      const sku = useSize ? `${model}${code}${sizeCodes[sizeIndex]}` : `${model}${code}`;
      const row = new Array(PRODUCT_DB_HEADERS.length).fill('');
      row[dbColumn_('거래처')] = supplier;
      row[dbColumn_('성별')] = gender;
      row[dbColumn_('카테고리')] = category;
      row[dbColumn_('모델명/품번')] = model;
      row[dbColumn_('모델SKU')] = sku;
      row[dbColumn_('상품명')] = title;
      row[dbColumn_('색상')] = color;
      row[dbColumn_('주얼리사이즈')] = size;
      row[dbColumn_('치수')] = dimension;
      row[dbColumn_('원가(부가세포함)')] = cost;
      row[dbColumn_('쿠팡 판매가')] = sale;
      row[dbColumn_('공급가')] = supply;
      row[dbColumn_('마진')] = supply - cost;
      row[dbColumn_('창고재고')] = 0;
      row[dbColumn_('누적입고')] = 0;
      row[dbColumn_('창고번호')] = warehouse;
      rows.push(row);
    });
  });
  assertUniqueProductKeys_(rows, '상품등록 옵션');
  return rows;
}

function saveProductImages_(items, preserveExisting) {
  const formulas = {};
  if (!Array.isArray(items) || !items.length) return formulas;
  const folder = getImageFolder_();
  items.forEach(item => {
    const filename = String(item.filename || '').trim();
    const dataUrl = String(item.dataUrl || '');
    const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (!filename || !match) return;
    if (!preserveExisting) {
      const existing = folder.getFilesByName(filename);
      while (existing.hasNext()) existing.next().setTrashed(true);
    }
    const blob = Utilities.newBlob(Utilities.base64Decode(match[2]), match[1], filename);
    const file = folder.createFile(blob);
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    const url = `https://drive.google.com/uc?export=view&id=${file.getId()}&v=${Date.now()}`;
    formulas[filename] = `=IMAGE("${url}",4,80,80)`;
  });
  return formulas;
}

// 시트 이미지 사본 폴더는 서버(lib/wms/google-drive-user.ts)와 같은 'NOID-B WMS 상품이미지' 하나만 쓴다.
// 서버는 이 이름으로 폴더를 찾으므로, 같은 이름 폴더가 2개 생기지 않게 먼저 찾아본다.
const IMAGE_FOLDER_NAME = 'NOID-B WMS 상품이미지';

function getImageFolder_() {
  const props = PropertiesService.getDocumentProperties();
  const storedId = props.getProperty('productDbImageFolderId');
  if (storedId) {
    try {
      const storedFolder = DriveApp.getFolderById(storedId);
      if (!storedFolder.isTrashed() && storedFolder.getName() === IMAGE_FOLDER_NAME) return storedFolder;
    } catch (error) { /* 아래에서 이름으로 다시 찾는다 */ }
  }
  const found = [];
  const it = DriveApp.getFoldersByName(IMAGE_FOLDER_NAME);
  while (it.hasNext()) {
    const f = it.next();
    if (!f.isTrashed()) found.push(f);
  }
  if (found.length > 1) {
    throw new Error("'" + IMAGE_FOLDER_NAME + "' 폴더가 " + found.length + "개 있습니다. 구글드라이브에서 하나만 남기고 정리해 주세요.");
  }
  const folder = found.length ? found[0] : DriveApp.createFolder(IMAGE_FOLDER_NAME);
  props.setProperty('productDbImageFolderId', folder.getId());
  return folder;
}

function formatProductDb_(db) {
  db.setFrozenRows(1);
  try { db.showColumns(1, PRODUCT_DB_HEADERS.length); } catch (error) { /* keep visible state */ }
  db.setColumnWidth(dbColumn_('이미지') + 1, 110);
  const header = db.getRange(1, 1, 1, PRODUCT_DB_HEADERS.length);
  header.setFontWeight('bold').setFontColor('#ffffff').setBackground('#1f4e78')
    .setHorizontalAlignment('center').setVerticalAlignment('middle').setWrap(true);
  db.setRowHeight(1, 32);
  if (db.getFilter()) db.getFilter().remove();
  if (db.getLastRow() > 1) db.getRange(1, 1, db.getLastRow(), PRODUCT_DB_HEADERS.length).createFilter();
  if (db.getLastRow() > 1) {
    db.getRange(2, dbColumn_('SKU ID') + 1, db.getLastRow() - 1, 1).setNumberFormat('@');
    db.getRange(2, dbColumn_('바코드') + 1, db.getLastRow() - 1, 1).setNumberFormat('@');
    db.getRange(2, dbColumn_('창고재고') + 1, db.getLastRow() - 1, 2).setNumberFormat('#,##0');
    db.getRange(2, dbColumn_('미입고') + 1, db.getLastRow() - 1, 1).setWrap(true);
    db.getRange(2, dbColumn_('최근발주일') + 1, db.getLastRow() - 1, 2).setNumberFormat('yyyy/MM/dd');
    db.getRange(2, dbColumn_('이전쿠팡공급가') + 1, db.getLastRow() - 1, 3).setNumberFormat('#,##0');
    db.getRange(2, dbColumn_('쿠팡 노출가') + 1, db.getLastRow() - 1, 1).setNumberFormat('#,##0');
    db.getRange(2, dbColumn_('노출상품ID') + 1, db.getLastRow() - 1, 2).setNumberFormat('@');
  }
  try { db.hideColumns(dbColumn_('성별') + 1); } catch (error) { /* already hidden */ }
  try { db.hideColumns(dbColumn_('카테고리') + 1); } catch (error) { /* already hidden */ }
  try { db.hideColumns(dbColumn_('기본순서') + 1); } catch (error) { /* already hidden */ }
}

/** 노출상품ID와 옵션ID를 천 단위 쉼표가 없는 일반 텍스트 숫자로 통일합니다. */
function normalizeCatalogIdColumns_(db) {
  const rowCount = Math.max(0, db.getLastRow() - 1);
  if (!rowCount) return 0;
  ['노출상품ID','옵션ID'].forEach(name => {
    const range = db.getRange(2, dbColumn_(name) + 1, rowCount, 1);
    const values = range.getDisplayValues().map(row => [normalizeSkuId_(row[0])]);
    range.setNumberFormat('@');
    range.setValues(values);
  });
  return rowCount;
}

/** 새 등록 상품이 항상 위에 오도록 복원용 순서를 채웁니다. */
function ensureProductDbDefaultOrder_(db) {
  const rowCount = Math.max(0, db.getLastRow() - 1);
  if (!rowCount) return;
  const orderColumn = dbColumn_('기본순서');
  const skuColumn = dbColumn_('SKU ID');
  const modelColumn = dbColumn_('모델명/품번');
  const values = db.getRange(2, 1, rowCount, PRODUCT_DB_HEADERS.length).getValues();
  let changed = false;
  // 기본순서가 빈 행(직접 추가한 행 등)은 지금 보이는 자리를 그대로 지키도록 바로 위 행보다 1 작은 값을 줍니다.
  // 맨 위에 있는 빈 행은 가장 큰 값 + 1을 받아 계속 맨 위에 남습니다.
  const maxOrder = values.reduce((max, row) => Math.max(max, number_(row[orderColumn])), 0);
  let previousOrder = 0;
  values.forEach(row => {
    const current = number_(row[orderColumn]);
    if (current) { previousOrder = current; return; }
    row[orderColumn] = previousOrder ? previousOrder - 1 : maxOrder + 1;
    previousOrder = row[orderColumn];
    changed = true;
  });
  const modelOrders = {};
  values.forEach(row => {
    const model = String(row[modelColumn] || '').trim();
    if (!model) return;
    modelOrders[model] = Math.max(number_(modelOrders[model]), number_(row[orderColumn]));
  });
  values.forEach(row => {
    const model = String(row[modelColumn] || '').trim();
    if (!model || number_(row[orderColumn]) === modelOrders[model]) return;
    row[orderColumn] = modelOrders[model];
    changed = true;
  });
  if (changed) db.getRange(2, orderColumn + 1, rowCount, 1).setValues(values.map(row => [row[orderColumn]]));
}

/** 기존행의 수기 현재상태 보호: 사이트 신규 저장 과정에서만 상태를 입력합니다. */
function normalizePendingRegistrationStatuses_(ss, db) {
  return 0;
}

/** 이미 아래쪽 기존 행에 덮어쓴 재등록 상품도 교체이력과 상태를 기준으로 맨 위에 복구합니다. */
function promoteReplacementPendingRows_(ss, db) {
  const rowCount = Math.max(0, db.getLastRow() - 1);
  if (!rowCount) return 0;
  const replacementModels = {};
  const history = ss.getSheetByName(SKU_REPLACEMENT_SHEET);
  if (history && history.getLastRow() > 1) {
    history.getRange(2, 3, history.getLastRow() - 1, 1).getDisplayValues().flat().forEach(value => {
      const model = String(value || '').trim();
      if (model) replacementModels[model] = true;
    });
  }
  const values = db.getRange(2, 1, rowCount, PRODUCT_DB_HEADERS.length).getValues();
  const modelColumn = dbColumn_('모델명/품번');
  const matchColumn = dbColumn_('현재상태');
  const skuColumn = dbColumn_('SKU ID');
  const orderColumn = dbColumn_('기본순서');
  // 수기로 표시한 신상승인대기/기존상품승인대기 행만 현재 순서를 유지한 채 최상단으로 올립니다.
  const base = 8000000000000000 + Date.now();
  const modelOrders = {};
  let promoted = 0;
  values.forEach((row, index) => {
    const model = String(row[modelColumn] || '').trim();
    const pending = ['신상승인대기','기존상품승인대기'].includes(String(row[matchColumn] || '').trim());
    const waitingForNewSku = !String(row[skuColumn] || '').trim();
    if (!model || !pending) return;
    if (!modelOrders[model]) modelOrders[model] = base - index;
    if (number_(row[orderColumn]) !== modelOrders[model]) {
      row[orderColumn] = modelOrders[model];
      promoted++;
    }
  });
  if (promoted) db.getRange(2, orderColumn + 1, rowCount, 1).setValues(values.map(row => [row[orderColumn]]));
  return promoted;
}

function sortProductDbDefault_(db) {
  const rowCount = Math.max(0, db.getLastRow() - 1);
  if (!rowCount) return;
  ensureProductDbDefaultOrder_(db);
  db.getRange(2, 1, rowCount, PRODUCT_DB_HEADERS.length)
    .sort([
      { column: dbColumn_('기본순서') + 1, ascending: false },
      { column: dbColumn_('모델명/품번') + 1, ascending: true },
      { column: dbColumn_('모델SKU') + 1, ascending: true },
    ]);
  applyProductDbCalculatedFormulas_(db);
}

/** 정렬 후에도 수식이 다른 행을 가리키지 않고 현재 행만 계산하게 합니다. */
function applyProductDbCalculatedFormulas_(db) {
  const rowCount = Math.max(0, db.getLastRow() - 1);
  if (!rowCount) return;
  const supplyFormulas = [];
  const marginFormulas = [];
  const saleOffsetFromSupply = dbColumn_('쿠팡 판매가') - dbColumn_('공급가');
  const supplyOffsetFromMargin = dbColumn_('공급가') - dbColumn_('마진');
  const costOffsetFromMargin = dbColumn_('원가(부가세포함)') - dbColumn_('마진');
  for (let row = 2; row < rowCount + 2; row++) {
    supplyFormulas.push([`=ROUND(RC[${saleOffsetFromSupply}]*0.58,0)`]);
    marginFormulas.push([`=RC[${supplyOffsetFromMargin}]-RC[${costOffsetFromMargin}]`]);
  }
  db.getRange(2, dbColumn_('공급가') + 1, rowCount, 1).setFormulasR1C1(supplyFormulas).setNumberFormat('#,##0');
  db.getRange(2, dbColumn_('마진') + 1, rowCount, 1).setFormulasR1C1(marginFormulas).setNumberFormat('#,##0');
}



function normalizePickingCheckboxes_(sheet) {
  if (sheet.getLastRow() < 3) return;
  const rowCount = sheet.getLastRow() - 2;
  const skus = sheet.getRange(3, 6, rowCount, 1).getDisplayValues().flat();
  const checks = sheet.getRange(3, 14, rowCount, 1).getValues();
  skus.forEach((sku, index) => {
    if (!String(sku || '').trim()) return;
    const cell = sheet.getRange(index + 3, 14);
    const current = checks[index][0] === true;
    cell.clearDataValidations().setValue(current).insertCheckboxes();
  });
}

function syncHeaders_(sheet, headers) {
  ensureSheetSize_(sheet, 1, headers.length);
  const lastColumn = sheet.getLastColumn();
  if (lastColumn > headers.length) sheet.deleteColumns(headers.length + 1, lastColumn - headers.length);
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
}

/** 제품DB 단일 관리로 전환되어 더 이상 사용하지 않는 상품입력 탭을 제거합니다. */
function removeObsoleteProductInputSheet_(ss) {
  const input = ss.getSheetByName('상품입력');
  if (input) ss.deleteSheet(input);
}

/** 제품DB는 기존 값을 헤더 이름에 맞춰 실제로 이동한 뒤 새 열 순서를 적용합니다. */
function syncProductDbHeaders_(sheet) {
  ensureSheetSize_(sheet, 1, PRODUCT_DB_HEADERS.length);
  const usedColumns = Math.max(sheet.getLastColumn(), PRODUCT_DB_HEADERS.length);
  const currentHeaders = sheet.getRange(1, 1, 1, usedColumns).getDisplayValues()[0].map(value => String(value || '').trim());
  const same = PRODUCT_DB_HEADERS.every((header, index) => currentHeaders[index] === header);
  if (same) return;
  const hasNamedHeaders = currentHeaders.some(header => PRODUCT_DB_HEADERS.includes(header));
  if (!hasNamedHeaders || sheet.getLastRow() < 2) {
    syncHeaders_(sheet, PRODUCT_DB_HEADERS);
    return;
  }
  const rowCount = sheet.getLastRow() - 1;
  const oldRange = sheet.getRange(2, 1, rowCount, usedColumns);
  const values = oldRange.getValues();
  const formulas = oldRange.getFormulas();
  const headerIndex = {};
  currentHeaders.forEach((header, index) => { if (header && headerIndex[header] === undefined) headerIndex[header] = index; });
  const reordered = values.map((row, rowIndex) => PRODUCT_DB_HEADERS.map(header => {
    const oldIndex = header === '현재상태' && headerIndex[header] === undefined
      ? headerIndex['SKU매칭상태'] : headerIndex[header];
    if (oldIndex === undefined) return '';
    return formulas[rowIndex][oldIndex] || row[oldIndex];
  }));
  oldRange.clearContent();
  syncHeaders_(sheet, PRODUCT_DB_HEADERS);
  sheet.getRange(2, 1, rowCount, PRODUCT_DB_HEADERS.length).setValues(reordered);
}

/** 이전 상태 열/값을 새 이름으로 안전하게 옮기며 그 외 수기 상태는 그대로 둡니다. */
function normalizeCurrentStatusLabels_(db) {
  const rowCount = Math.max(0, db.getLastRow() - 1);
  if (!rowCount) return 0;
  const column = dbColumn_('현재상태');
  const range = db.getRange(2, column + 1, rowCount, 1);
  const values = range.getValues();
  let changed = 0;
  values.forEach(row => {
    const current = String(row[0] || '').trim();
    if (current === '재등록대기') { row[0] = '기존상품승인대기'; changed++; }
    else if (current === '등록대기') { row[0] = '신상승인대기'; changed++; }
  });
  if (changed) range.setValues(values);
  return changed;
}

function ensureSheetSize_(sheet, rows, columns) {
  if (sheet.getMaxRows() < rows) sheet.insertRowsAfter(sheet.getMaxRows(), rows - sheet.getMaxRows());
  if (sheet.getMaxColumns() < columns) sheet.insertColumnsAfter(sheet.getMaxColumns(), columns - sheet.getMaxColumns());
}

function findModelRow_(sheet, modelColumn, model) {
  if (!model || sheet.getLastRow() < 2) return 0;
  const values = sheet.getRange(2, modelColumn, sheet.getLastRow() - 1, 1).getDisplayValues().flat();
  const wanted = String(model).trim().toLowerCase();
  const index = values.findIndex(value => String(value).trim().toLowerCase() === wanted);
  return index < 0 ? 0 : index + 2;
}

function modelExists_(db, model) {
  return Boolean(findModelRow_(db, dbColumn_('모델명/품번') + 1, model));
}

function splitList_(value) {
  return String(value || '').split(/[,，]/).map(item => item.trim()).filter(Boolean);
}

function colorCode_(option) {
  const value = String(option || '').toLowerCase();
  const codes = [];
  if (value.includes('로즈') || value.includes('rose gold') || value.includes('rosegold')) codes.push('RG');
  else if (value.includes('골드') || value.includes('gold')) codes.push('GO');
  else if (value.includes('실버') || value.includes('silver')) codes.push('SI');
  if ((value.includes('화이트') || value.includes('white')) && codes.indexOf('WH') < 0) codes.push('WH');
  if ((value.includes('블랙') || value.includes('black')) && codes.indexOf('BK') < 0) codes.push('BK');
  if (codes.length) return codes.join('');
  const others = [[/레드|빨강|red/, 'RD'], [/핑크|pink/, 'PK'], [/블루|파랑|blue/, 'BL'], [/그린|초록|green/, 'GR'], [/퍼플|보라|purple/, 'PP'], [/브라운|brown/, 'BR'], [/베이지|beige/, 'BE'], [/네이비|navy/, 'NV'], [/그레이|회색|gray|grey/, 'GY'], [/아이보리|ivory/, 'IV'], [/민트|mint/, 'MT'], [/옐로|노랑|yellow/, 'YE']];
  for (let i = 0; i < others.length; i++) if (others[i][0].test(value)) return others[i][1];
  // 2026-12-15 사용자 지침: 파일명·모델SKU에 한글 금지. 코드표에 없는 한글 색은 글자를 잘라 붙이지 않고 ''(사이트에서 약자를 정해 보냄).
  if (/[^\x00-\x7f]/.test(value.replace(/\s+/g, ''))) return '';
  return value.replace(/[^a-z0-9]/g, '').slice(0, 2).toUpperCase();
}

function sizeOptionCodes_(sizes) {
  const used = {};
  return (Array.isArray(sizes) ? sizes : []).map((size, index) => {
    const numeric = String(size || '').replace(/[^0-9]/g, '');
    const base = numeric || colorCode_(size) || ('SZ' + (index + 1));
    let code = base;
    let suffix = 2;
    while (used[code]) code = base + suffix++;
    used[code] = true;
    return code;
  });
}

function number_(value) {
  const number = Number(String(value || '').replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(number) ? number : 0;
}

function cleanText_(value) {
  let text = String(value == null ? '' : value);
  text = text.replace(/&nbsp;/gi, ' ')
    .replace(/&#x([0-9a-f]+);/gi, function(_, code) { return String.fromCharCode(parseInt(code, 16)); })
    .replace(/&#(\d+);/g, function(_, code) { return String.fromCharCode(Number(code)); })
    .replace(/\u00a0/g, ' ')
    .replace(/\uB178\uC774\uB4DC\uBE44/gi, ' ');
  return text.replace(/[\t ]+/g, ' ').trim();
}

function normalizeTextColumn_(sheet, column) {
  const rowCount = Math.max(0, sheet.getLastRow() - 1);
  if (!rowCount || column < 1 || column > sheet.getLastColumn()) return 0;
  const range = sheet.getRange(2, column, rowCount, 1);
  const values = range.getValues();
  let changed = 0;
  values.forEach(row => {
    const cleaned = cleanText_(row[0]);
    if (String(row[0] == null ? '' : row[0]) !== cleaned) { row[0] = cleaned; changed++; }
  });
  if (changed) range.setValues(values);
  return changed;
}

function normalizeSupplierName_(value) {
  let supplier = String(value || '').trim();
  supplier = supplier.replace(/\s*\((?:여성|남성|여자|남자|남녀공용)\)\s*$/u, '').trim();
  if (!supplier || /^(?:부산|여성 거래처|남성 거래처|공용 거래처|공용거래처)$/u.test(supplier)) return '프리스타일';
  return supplier;
}

function normalizeSupplierColumn_(sheet, column) {
  const rowCount = Math.max(0, sheet.getLastRow() - 1);
  if (!rowCount) return 0;
  const range = sheet.getRange(2, column, rowCount, 1);
  const values = range.getValues();
  let changed = 0;
  values.forEach(row => {
    const normalized = normalizeSupplierName_(row[0]);
    if (String(row[0] || '').trim() !== normalized) { row[0] = normalized; changed++; }
  });
  if (changed) range.setValues(values);
  return changed;
}

function normalizeSuppliers_(db) {
  normalizeSupplierColumn_(db, dbColumn_('거래처') + 1);
}

function listSuppliers_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const db = getOrCreateSheet_(ss, '제품DB');
  removeObsoleteProductInputSheet_(ss);
  syncProductDbHeaders_(db);
  normalizeCurrentStatusLabels_(db);
  normalizeSuppliers_(db);
  const suppliers = ['프리스타일'];
  const add = value => {
    const normalized = normalizeSupplierName_(value);
    if (normalized && suppliers.indexOf(normalized) < 0) suppliers.push(normalized);
  };
  if (db.getLastRow() > 1) db.getRange(2, dbColumn_('거래처') + 1, db.getLastRow() - 1, 1).getDisplayValues().flat().forEach(add);
  const rest = suppliers.filter(value => value !== '프리스타일').sort((a, b) => a.localeCompare(b));
  return json_({ ok: true, suppliers: ['프리스타일'].concat(rest) });
}

function normalizeQuoteQueuePayloads_(sheet) {
  const rowCount = Math.max(0, sheet.getLastRow() - 1);
  if (!rowCount) return;
  const range = sheet.getRange(2, 6, rowCount, 1);
  const values = range.getValues();
  let changed = false;
  values.forEach(row => {
    const before = String(row[0] || '');
    const after = before.replace(/\uB178\uC774\uB4DC\uBE44/gi, '').replace(/[\t ]+/g, ' ').trim();
    if (before !== after) { row[0] = after; changed = true; }
  });
  if (changed) range.setValues(values);
}

function normalizeStoredDrafts_() {
  const props = PropertiesService.getDocumentProperties();
  const values = props.getProperties();
  Object.keys(values).filter(key => key.indexOf('draft:') === 0).forEach(key => {
    const before = String(values[key] || '');
    const after = before.replace(/\uB178\uC774\uB4DC\uBE44/gi, '').replace(/[\t ]+/g, ' ');
    if (before !== after) props.setProperty(key, after);
  });
}

function purgeNonRocketSkus_(db, master) {
  const rows = dbMatrix_(db);
  const barcodeColumn = dbColumn_('바코드');
  const keptRows = rows.filter(row => !/^S/i.test(String(row[barcodeColumn] || '').trim()));
  const removedDb = rows.length - keptRows.length;
  if (removedDb) writeDbMatrix_(db, keptRows);

  const masterRows = master.getLastRow() > 1
    ? master.getRange(2, 1, master.getLastRow() - 1, SKU_MASTER_HEADERS.length).getValues() : [];
  const keptMaster = masterRows.filter(row => !/^S/i.test(String(row[2] || '').trim()));
  if (keptMaster.length) master.getRange(2, 1, keptMaster.length, SKU_MASTER_HEADERS.length).setValues(keptMaster);
  if (masterRows.length > keptMaster.length) {
    master.getRange(keptMaster.length + 2, 1, masterRows.length - keptMaster.length, SKU_MASTER_HEADERS.length).clearContent();
  }
  return { db: removedDb, master: masterRows.length - keptMaster.length };
}

function dbMatrix_(db) {
  if (db.getLastRow() < 2) return [];
  const range = db.getRange(2, 1, db.getLastRow() - 1, PRODUCT_DB_HEADERS.length);
  const values = range.getValues();
  const formulas = range.getFormulas();
  return values.map((row, rowIndex) => row.map((value, columnIndex) => formulas[rowIndex][columnIndex] || value));
}

function dbColumn_(name) {
  const index = PRODUCT_DB_HEADERS.indexOf(name);
  if (index < 0) throw new Error('제품DB 열을 찾을 수 없습니다: ' + name);
  return index;
}

function assertUniqueProductKeys_(rows, label) {
  const keys = ['모델SKU','SKU ID','옵션ID'];
  keys.forEach(name => {
    const column = dbColumn_(name);
    const seen = {};
    (Array.isArray(rows) ? rows : []).forEach(row => {
      const value = String(row[column] || '').trim();
      if (!value) return;
      if (seen[value]) throw new Error((label || '제품DB') + '의 ' + name + '가 중복됩니다: ' + value);
      seen[value] = true;
    });
  });
}

function dedupeProductDbRows_(sourceRows) {
  const rows = (Array.isArray(sourceRows) ? sourceRows : []).map(row => {
    const next = row.slice(0, PRODUCT_DB_HEADERS.length);
    while (next.length < PRODUCT_DB_HEADERS.length) next.push('');
    return next;
  });
  const removed = {};
  const maps = {};
  const priority = row => {
    let score = row.reduce((total, value) => total + (String(value == null ? '' : value).trim() ? 1 : 0), 0);
    if (String(row[dbColumn_('현재상태')] || '').indexOf('기존상품승인대기') >= 0) score += 10000;
    if (String(row[dbColumn_('모델SKU')] || '').trim()) score += 1000;
    if (String(row[dbColumn_('SKU ID')] || '').trim()) score += 500;
    if (String(row[dbColumn_('옵션ID')] || '').trim()) score += 200;
    if (String(row[dbColumn_('창고번호')] || '').trim()) score += 50;
    return score;
  };
  ['모델SKU','SKU ID','옵션ID'].forEach(name => {
    const column = dbColumn_(name);
    maps[name] = {};
    rows.forEach((row, index) => {
      if (removed[index]) return;
      const value = String(row[column] || '').trim();
      if (!value) return;
      const keeperIndex = maps[name][value];
      if (keeperIndex === undefined) { maps[name][value] = index; return; }
      let keepIndex = keeperIndex;
      let dropIndex = index;
      if (priority(row) > priority(rows[keeperIndex])) { keepIndex = index; dropIndex = keeperIndex; maps[name][value] = index; }
      const keeper = rows[keepIndex];
      const dropped = rows[dropIndex];
      for (let field = 0; field < PRODUCT_DB_HEADERS.length; field++) {
        if (!String(keeper[field] == null ? '' : keeper[field]).trim() && String(dropped[field] == null ? '' : dropped[field]).trim()) keeper[field] = dropped[field];
      }
      removed[dropIndex] = true;
    });
  });
  return { rows: rows.filter((row, index) => !removed[index]), removed: Object.keys(removed).length };
}

function dedupeProductDbUniqueKeys_(db) {
  const result = dedupeProductDbRows_(dbMatrix_(db));
  if (result.removed) writeDbMatrix_(db, result.rows);
  return result.removed;
}

function retiredSkuSet_(ss) {
  const result = {};
  const history = ss.getSheetByName(SKU_REPLACEMENT_SHEET);
  if (!history || history.getLastRow() < 2) return result;
  history.getRange(2, 4, history.getLastRow() - 1, 1).getDisplayValues().flat().forEach(value => {
    const sku = String(value || '').trim();
    if (sku) result[sku] = true;
  });
  return result;
}

function replacementModelAlias_(value) {
  return String(value || '').trim().toLowerCase().replace(/^([a-z]+)0+(\d)/, '$1$2');
}

function purgeRetiredProductRows_(ss, db) {
  const retired = retiredSkuSet_(ss);
  const rows = dbMatrix_(db);
  const skuColumn = dbColumn_('SKU ID');
  const pendingModels = {};
  rows.forEach(row => {
    const model = replacementModelAlias_(row[dbColumn_('모델명/품번')]);
    const modelSku = String(row[dbColumn_('모델SKU')] || '').trim();
    const sku = String(row[skuColumn] || '').trim();
    if (model && modelSku && !sku) pendingModels[model] = true;
  });
  const replacementModelBySku = {};
  const history = ss.getSheetByName(SKU_REPLACEMENT_SHEET);
  if (history && history.getLastRow() > 1) {
    history.getRange(2, 1, history.getLastRow() - 1, Math.min(history.getLastColumn(), SKU_REPLACEMENT_HEADERS.length)).getDisplayValues().forEach(row => {
      const sku = String(row[3] || '').trim();
      if (sku) replacementModelBySku[sku] = replacementModelAlias_(row[2]);
    });
  }
  const kept = rows.filter(row => {
    const sku = String(row[skuColumn] || '').trim();
    return !retired[sku] || !pendingModels[replacementModelBySku[sku]];
  });
  const removed = rows.length - kept.length;
  if (removed) writeDbMatrix_(db, kept);
  return removed;
}

function repairReplacementDataFromHistory_(ss, db) {
  const history = ss.getSheetByName(SKU_REPLACEMENT_SHEET);
  if (!history || history.getLastRow() < 2) return { restoredFields: 0, restoredRows: 0 };
  const historyValues = history.getRange(2, 1, history.getLastRow() - 1, Math.min(history.getLastColumn(), SKU_REPLACEMENT_HEADERS.length)).getValues();
  const batches = {};
  historyValues.forEach((historyRow, index) => {
    if (['동일모델재등록','재등록중복정리'].includes(String(historyRow[6] || '').trim())) return;
    const batchId = String(historyRow[7] || '').trim() || ('legacy:' + String(historyRow[1] || '') + '>' + String(historyRow[2] || ''));
    if (!batches[batchId]) batches[batchId] = { id: batchId, oldModel: String(historyRow[1] || ''), newModel: String(historyRow[2] || ''), lastIndex: index, rows: [] };
    batches[batchId].lastIndex = index;
    let parsed = null;
    if (historyRow[8]) {
      try { parsed = archivedProductDbRow_(JSON.parse(String(historyRow[8]))); } catch (error) { /* fallback below */ }
    }
    if (!parsed) {
      parsed = new Array(PRODUCT_DB_HEADERS.length).fill('');
      parsed[dbColumn_('모델명/품번')] = String(historyRow[1] || '');
      parsed[dbColumn_('SKU ID')] = String(historyRow[3] || '');
      parsed[dbColumn_('바코드')] = String(historyRow[4] || '');
      parsed[dbColumn_('창고번호')] = String(historyRow[5] || '');
    }
    batches[batchId].rows.push(parsed);
  });
  const latestByModel = {};
  Object.keys(batches).forEach(id => {
    const batch = batches[id];
    const alias = replacementModelAlias_(batch.newModel);
    if (!alias) return;
    if (!latestByModel[alias] || batch.lastIndex > latestByModel[alias].lastIndex) latestByModel[alias] = batch;
  });

  let rows = dbMatrix_(db);
  const skuColumn = dbColumn_('SKU ID');
  const modelColumn = dbColumn_('모델명/품번');
  const modelSkuColumn = dbColumn_('모델SKU');
  const activeModels = {};
  const pendingByModel = {};
  rows.forEach((row, index) => {
    const alias = replacementModelAlias_(row[modelColumn]);
    if (!alias) return;
    activeModels[alias] = true;
    if (!String(row[skuColumn] || '').trim() && String(row[modelSkuColumn] || '').trim()) {
      if (!pendingByModel[alias]) pendingByModel[alias] = [];
      pendingByModel[alias].push(index);
    }
  });

  let restoredFields = 0;
  Object.keys(pendingByModel).forEach(alias => {
    const batch = latestByModel[alias];
    if (!batch || !batch.rows.length) return;
    const indices = pendingByModel[alias];
    const current = indices.map(index => rows[index]);
    const merged = mergeReplacementRows_(current, batch.rows, false);
    merged.rows.forEach((mergedRow, position) => {
      const before = rows[indices[position]];
      ['창고재고','누적입고','미입고','최근발주일','창고번호','현재상태','패키지','제조국명'].forEach(name => {
        const column = dbColumn_(name);
        if (String(before[column] || '') !== String(mergedRow[column] || '') && String(mergedRow[column] || '').trim()) restoredFields++;
      });
      rows[indices[position]] = mergedRow;
    });
  });

  const existingSkus = {};
  rows.forEach(row => { const sku = String(row[skuColumn] || '').trim(); if (sku) existingSkus[sku] = true; });
  let restoredRows = 0;
  Object.keys(latestByModel).forEach(alias => {
    if (activeModels[alias]) return;
    latestByModel[alias].rows.forEach(oldRow => {
      const sku = String(oldRow[skuColumn] || '').trim();
      if (!sku || existingSkus[sku]) return;
      rows.push(oldRow.slice(0, PRODUCT_DB_HEADERS.length));
      existingSkus[sku] = true;
      restoredRows++;
    });
  });

  const result = dedupeProductDbRows_(rows);
  if (restoredFields || restoredRows || result.removed) writeDbMatrix_(db, result.rows);
  return { restoredFields: restoredFields, restoredRows: restoredRows, duplicatesRemoved: result.removed };
}

function ensureDbRow_(rows, skuMap, sku, name) {
  let index = skuMap[String(sku || '').trim()];
  if (index !== undefined) return index;
  const row = Array(PRODUCT_DB_HEADERS.length).fill('');
  row[dbColumn_('SKU ID')] = String(sku || '').trim();
  row[dbColumn_('상품명')] = String(name || '');
  rows.push(row);
  index = rows.length - 1;
  skuMap[String(sku || '').trim()] = index;
  return index;
}

function writeDbMatrix_(db, rows) {
  const oldRows = Math.max(0, db.getLastRow() - 1);
  if (!rows.length) {
    if (oldRows) db.getRange(2, 1, oldRows, PRODUCT_DB_HEADERS.length).clearContent();
    return;
  }
  ensureSheetSize_(db, rows.length + 1, PRODUCT_DB_HEADERS.length);
  const normalizedRows = rows.map(source => {
    const row = source.slice(0, PRODUCT_DB_HEADERS.length);
    while (row.length < PRODUCT_DB_HEADERS.length) row.push('');
    row[dbColumn_('노출상품ID')] = normalizeSkuId_(row[dbColumn_('노출상품ID')]);
    row[dbColumn_('옵션ID')] = normalizeSkuId_(row[dbColumn_('옵션ID')]);
    return row;
  });
  db.getRange(2, dbColumn_('SKU ID') + 1, rows.length, 1).setNumberFormat('@');
  db.getRange(2, dbColumn_('바코드') + 1, rows.length, 1).setNumberFormat('@');
  db.getRange(2, dbColumn_('노출상품ID') + 1, rows.length, 2).setNumberFormat('@');
  db.getRange(2, 1, rows.length, PRODUCT_DB_HEADERS.length).setValues(normalizedRows);
  if (oldRows > rows.length) db.getRange(rows.length + 2, 1, oldRows - rows.length, PRODUCT_DB_HEADERS.length).clearContent();
  formatProductDb_(db);
  sortProductDbDefault_(db);
}

function normalizeSkuMatchText_(value) {
  return String(value || '').toLowerCase().replace(/\uB178\uC774\uB4DC\uBE44/g, '').replace(/[^0-9a-z가-힣]/g, '');
}

function scorePendingSkuMatch_(itemName, row) {
  const name = normalizeSkuMatchText_(itemName);
  const title = normalizeSkuMatchText_(row[dbColumn_('상품명')]);
  const color = normalizeSkuMatchText_(row[dbColumn_('색상')]);
  const size = normalizeSkuMatchText_(row[dbColumn_('주얼리사이즈')]);
  if (!name) return 0;
  const expected = normalizeSkuMatchText_([row[dbColumn_('상품명')], row[dbColumn_('색상')], row[dbColumn_('주얼리사이즈')]].join(' '));
  if (name === expected) return 100;
  let score = 0;
  if (title.length >= 5 && name.includes(title)) score = 82;
  else {
    const tokens = cleanText_(row[dbColumn_('상품명')]).toLowerCase().split(/[^0-9a-z가-힣]+/)
      .map(token => normalizeSkuMatchText_(token)).filter(token => token.length >= 2);
    const meaningful = [...new Set(tokens.filter(token => !['써지컬스틸','여성','남성','남녀공용'].includes(token)))];
    const matchedTokens = meaningful.filter(token => name.includes(token)).length;
    const ratio = meaningful.length ? matchedTokens / meaningful.length : 0;
    if (ratio < 0.5 || matchedTokens < 2) return 0;
    score = 55 + Math.round(ratio * 25);
  }
  if (color) score += name.includes(color) ? 12 : -10;
  if (size) {
    const sizeDigits = String(size).replace(/[^0-9]/g, '');
    if (sizeDigits) score += name.includes(sizeDigits) ? 12 : -8;
    else score += name.includes(size) ? 8 : 0;
  }
  return Math.max(0, Math.min(100, score));
}

/** 상품명 또는 모델SKU에서 RGWH/RGBK/SIWH/SIBK/GOWH/GOBK 옵션 코드를 찾습니다. */
function skuOptionCode_(value) {
  const raw = String(value || '').trim();
  const modelMatch = raw.toUpperCase().match(/(?:^|[-_])(RG|SI|GO)(WH|BK)$/);
  if (modelMatch) return modelMatch[1] + modelMatch[2];
  const text = normalizeSkuMatchText_(raw);
  let metal = '';
  if (text.indexOf('로즈골드') >= 0) metal = 'RG';
  else if (text.indexOf('실버') >= 0) metal = 'SI';
  else if (text.indexOf('골드') >= 0) metal = 'GO';
  let color = '';
  if (text.indexOf('화이트') >= 0) color = 'WH';
  else if (text.indexOf('블랙') >= 0) color = 'BK';
  return metal && color ? metal + color : '';
}

function findPendingSkuMatch_(rows, itemName, candidateIndexes, availableCandidates) {
  const skuColumn = dbColumn_('SKU ID');
  const modelSkuColumn = dbColumn_('모델SKU');
  const statusColumn = dbColumn_('발주가능상태');
  const barcodeColumn = dbColumn_('바코드');
  const matchColumn = dbColumn_('현재상태');
  const scored = [];
  const indexes = Array.isArray(candidateIndexes) ? candidateIndexes : rows.map((row, index) => index);
  const itemOptionCode = skuOptionCode_(itemName);
  const optionMatches = itemOptionCode ? indexes.filter(index => {
    const row = rows[index];
    return row && skuOptionCode_(row[modelSkuColumn]) === itemOptionCode;
  }) : [];
  const searchIndexes = optionMatches.length ? optionMatches : indexes;
  searchIndexes.forEach(index => {
    if (availableCandidates && !availableCandidates[index]) return;
    const row = rows[index];
    if (String(row[skuColumn] || '').trim()
      || String(row[statusColumn] || '').trim()
      || String(row[barcodeColumn] || '').trim()
      || !String(row[modelSkuColumn] || '').trim()) return;
    if (!['신상승인대기','기존상품승인대기'].includes(String(row[matchColumn] || '').trim())) return;
    let score = scorePendingSkuMatch_(itemName, row);
    if (itemOptionCode && skuOptionCode_(row[modelSkuColumn]) === itemOptionCode) {
      score = optionMatches.length === 1 ? 100 : Math.min(100, score + 8);
    }
    if (score >= 70) scored.push({ index: index, score: score });
  });
  scored.sort((a, b) => b.score - a.score);
  if (!scored.length) return null;
  const top = scored[0];
  const tied = scored.filter(item => item.score === top.score).length > 1;
  return { index: top.index, score: top.score, automatic: top.score >= 90 && !tied, tied: tied };
}

function importSkuMaster_(ss, db, items) {
  const master = getOrCreateSheet_(ss, SKU_MASTER_SHEET);
  syncHeaders_(master, SKU_MASTER_HEADERS);
  master.hideSheet();
  const originalMasterRows = master.getLastRow() > 1 ? master.getRange(2, 1, master.getLastRow() - 1, SKU_MASTER_HEADERS.length).getValues() : [];
  const masterRows = originalMasterRows.filter(row => !/^S/i.test(String(row[2] || '').trim()));
  const known = {};
  masterRows.forEach((row, index) => { const sku = String(row[0] || '').trim(); if (sku) known[sku] = index; });
  const bootstrap = masterRows.length === 0;
  const now = new Date();
  const rows = dbMatrix_(db);
  const retired = retiredSkuSet_(ss);
  const skuColumn = dbColumn_('SKU ID');
  const modelSkuColumn = dbColumn_('모델SKU');
  const statusColumn = dbColumn_('발주가능상태');
  const barcodeColumn = dbColumn_('바코드');
  const skuMap = {};
  rows.forEach((row, index) => {
    const sku = normalizeSkuId_(row[skuColumn]);
    if (!sku) return;
    const current = skuMap[sku];
    if (current === undefined || (!String(rows[current][modelSkuColumn] || '').trim() && String(row[modelSkuColumn] || '').trim())) skuMap[sku] = index;
  });
  const pendingCandidateIndexes = [];
  const availablePendingCandidates = {};
  rows.forEach((row, index) => {
    const waiting = !String(row[skuColumn] || '').trim()
      && !String(row[statusColumn] || '').trim()
      && !String(row[barcodeColumn] || '').trim()
      && String(row[modelSkuColumn] || '').trim()
      && ['신상승인대기','기존상품승인대기'].includes(String(row[dbColumn_('현재상태')] || '').trim());
    if (!waiting) return;
    pendingCandidateIndexes.push(index);
    availablePendingCandidates[index] = true;
  });
  const matchLog = [];
  const resolvedSkus = {};
  let updated = 0;
  let matched = 0;
  let review = 0;
  let newSkus = 0;
  let retiredSkipped = 0;
  const skuAssignments = [];

  (Array.isArray(items) ? items : []).filter(item => !/^S/i.test(String(item.barcode || '').trim())).forEach(item => {
    const sku = normalizeSkuId_(item.sku);
    if (!sku) return;
    const itemName = cleanText_(item.name);
    const isNew = known[sku] === undefined;
    const masterRow = [sku,itemName,String(item.barcode || ''),String(item.status || ''),isNew ? now : masterRows[known[sku]][4],now];
    if (isNew) { known[sku] = masterRows.length; masterRows.push(masterRow); newSkus++; }
    else masterRows[known[sku]] = masterRow;
    if (retired[sku]) {
      retiredSkipped++;
      return;
    }
    const existingIndex = skuMap[sku];
    // 승인대기 행 자동연결은 최초 기준선 생성 후, 직전 업로드에 없던 신규 SKU만 허용합니다.
    const candidate = existingIndex === undefined && isNew && !bootstrap
      ? findPendingSkuMatch_(rows, itemName, pendingCandidateIndexes, availablePendingCandidates) : null;
    const targetIndex = existingIndex !== undefined ? existingIndex : (candidate && candidate.automatic ? candidate.index : undefined);
    if (targetIndex === undefined) {
      if (isNew && !bootstrap) review++;
      matchLog.push(['이관 실패',sku,itemName,String(item.barcode || ''),candidate ? String(rows[candidate.index][modelSkuColumn] || '') : '',candidate ? String(rows[candidate.index][dbColumn_('모델명/품번')] || '') : '',candidate ? candidate.score : 0,now,
        candidate ? (candidate.tied ? '동점 후보가 여러 개입니다. 제품DB는 수정하지 않았습니다.' : '자동연결 기준 미달로 제품DB는 수정하지 않았습니다.') : '신규 SKU에 맞는 승인대기 행을 찾지 못해 제품DB는 수정하지 않았습니다.']);
      return;
    }
    if (candidate && candidate.automatic) {
      availablePendingCandidates[targetIndex] = false;
      matched++;
      skuAssignments.push({ index: targetIndex, sku: sku });
      matchLog.push(['자동연결',sku,itemName,String(item.barcode || ''),String(rows[targetIndex][modelSkuColumn] || ''),String(rows[targetIndex][dbColumn_('모델명/품번')] || ''),candidate.score,now,'신규 SKU를 기존 승인대기 행에 연결하고 허용된 4개 필드만 갱신']);
    }
    updated++;
    const row = rows[targetIndex];
    row[skuColumn] = sku;
    row[dbColumn_('상품명')] = itemName;
    row[dbColumn_('바코드')] = String(item.barcode || '');
    row[dbColumn_('발주가능상태')] = String(item.status || '');
    skuMap[sku] = targetIndex;
    resolvedSkus[sku] = true;
  });

  // 기존 SKU 행은 상품명·발주가능상태·바코드만 갱신합니다. SKU ID는 신규 자동연결 행에만 씁니다.
  if (rows.length) {
    ['상품명','발주가능상태','바코드'].forEach(name => {
      const column = dbColumn_(name);
      const range = db.getRange(2, column + 1, rows.length, 1);
      if (name === '바코드') range.setNumberFormat('@');
      range.setValues(rows.map(row => [row[column]]));
    });
    skuAssignments.forEach(assignment => {
      db.getRange(assignment.index + 2, skuColumn + 1).setNumberFormat('@').setValue(assignment.sku);
    });
  }
  if (masterRows.length) {
    ensureSheetSize_(master, masterRows.length + 1, SKU_MASTER_HEADERS.length);
    master.getRange(2, 1, masterRows.length, SKU_MASTER_HEADERS.length).setValues(masterRows);
  }
  if (originalMasterRows.length > masterRows.length) {
    master.getRange(masterRows.length + 2, 1, originalMasterRows.length - masterRows.length, SKU_MASTER_HEADERS.length).clearContent();
  }
  return json_({ ok: true, inserted: 0, updated: updated, total: rows.length,
    baseline: bootstrap, newSkus: bootstrap ? 0 : newSkus, matched: matched, review: review,
    retiredSkipped: retiredSkipped,
    duplicatesRemoved: 0,
    removedNonRocket: originalMasterRows.length - masterRows.length,
    strictFields: ['SKU ID','상품명','발주가능상태','바코드'] });
}

/** 잘못 생성된 SKU 전용행을 지정된 기존 모델SKU 행으로 옮기고 전용행만 삭제합니다. */
function repairSkuUploadDuplicates_(db, mappings) {
  return json_({ ok: false, moved: 0, deleted: 0,
    error: '중복행 자동 이동·삭제 기능은 안전을 위해 중단됐습니다. dry-run, 전체 백업, 모델SKU 1:1 검증을 거친 부분 갱신 API를 사용해주세요.' });
}

/** _입고요약 구형 12열을 현재 14열 구조로 값 손실 없이 이동합니다. 이미 현재 구조면 아무 것도 하지 않습니다. */
function syncInboundHistoryHeaders_(sheet) {
  const aliases = {
    '입고수량': ['입고수량','총입고'],
    '순입고': ['순입고','순누적입고']
  };
  const usedColumns = Math.max(sheet.getLastColumn(), INBOUND_HISTORY_HEADERS.length);
  ensureSheetSize_(sheet, 1, usedColumns);
  const currentHeaders = sheet.getRange(1, 1, 1, usedColumns).getDisplayValues()[0].map(value => String(value || '').trim());
  if (INBOUND_HISTORY_HEADERS.every((header, index) => currentHeaders[index] === header)) return;
  const headerIndex = {};
  currentHeaders.forEach((header, index) => { if (header && headerIndex[header] === undefined) headerIndex[header] = index; });
  const hasKnownHeaders = currentHeaders.some(header => header && (
    INBOUND_HISTORY_HEADERS.includes(header) || header === '총입고' || header === '순누적입고'
  ));
  if (!hasKnownHeaders || sheet.getLastRow() < 2) {
    syncHeaders_(sheet, INBOUND_HISTORY_HEADERS);
    return;
  }
  const rowCount = sheet.getLastRow() - 1;
  const values = sheet.getRange(2, 1, rowCount, usedColumns).getValues();
  const reordered = values.map(row => INBOUND_HISTORY_HEADERS.map(header => {
    const candidates = aliases[header] || [header];
    const sourceHeader = candidates.find(candidate => headerIndex[candidate] !== undefined);
    return sourceHeader === undefined ? '' : row[headerIndex[sourceHeader]];
  }));
  sheet.getRange(2, 1, rowCount, usedColumns).clearContent();
  syncHeaders_(sheet, INBOUND_HISTORY_HEADERS);
  sheet.getRange(2, 1, rowCount, INBOUND_HISTORY_HEADERS.length).setValues(reordered);
}

function assertNoExistingProductKeyCollisions_(db, rows) {
  const existingRows = dbMatrix_(db);
  ['모델SKU','SKU ID','옵션ID'].forEach(name => {
    const column = dbColumn_(name);
    const existing = {};
    existingRows.forEach(row => {
      const value = String(row[column] || '').trim().toUpperCase();
      if (value) existing[value] = (existing[value] || 0) + 1;
    });
    (Array.isArray(rows) ? rows : []).forEach(row => {
      const value = String(row[column] || '').trim().toUpperCase();
      if (value && existing[value]) throw new Error('새 등록 중단: ' + name + ' "' + value + '"가 제품DB에 이미 ' + existing[value] + '건 존재합니다.');
    });
  });
}

function backupProductDbSheet_(ss, db, reason) {
  const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'Asia/Seoul', 'yyyyMMdd_HHmmss');
  const base = '_백업_제품DB_' + stamp + '_' + String(reason || '저장').replace(/[^0-9A-Za-z가-힣_-]/g, '').slice(0, 20);
  let name = base.slice(0, 95);
  let suffix = 2;
  while (ss.getSheetByName(name)) name = (base.slice(0, 90) + '_' + suffix++).slice(0, 95);
  const backup = db.copyTo(ss).setName(name);
  backup.hideSheet();
  return name;
}

function normalizeLegacyGender_(value) {
  const text = String(value || '').trim();
  if (text === '여성용') return '여성';
  if (text === '남성용') return '남성';
  if (text === '남녀공용') return '남녀공용';
  return text;
}

function importLegacyProducts_(ss, db, items) {
  const retired = retiredSkuSet_(ss);
  const skuColumn = dbColumn_('SKU ID');
  const originalRows = dbMatrix_(db);
  const activeRows = originalRows.filter(row => !retired[String(row[skuColumn] || '').trim()]);
  const deduped = dedupeProductDbRows_(activeRows);
  const rows = deduped.rows;
  const removedRetired = originalRows.length - activeRows.length;
  const skuMap = {};
  rows.forEach((row, index) => {
    const sku = String(row[skuColumn] || '').trim();
    if (sku) skuMap[sku] = index;
  });

  const ensureRow = (sku) => {
    if (skuMap[sku] !== undefined) return skuMap[sku];
    const row = new Array(PRODUCT_DB_HEADERS.length).fill('');
    row[skuColumn] = sku;
    rows.push(row);
    skuMap[sku] = rows.length - 1;
    return rows.length - 1;
  };
  const setBlank = (row, columnName, value) => {
    const text = cleanText_(value);
    if (!text) return false;
    const column = dbColumn_(columnName);
    if (String(row[column] || '').trim()) return false;
    row[column] = text;
    return true;
  };

  let matched = 0;
  let inserted = 0;
  let fieldsFilled = 0;
  let retiredSkipped = 0;
  (Array.isArray(items) ? items : []).forEach(item => {
    const sku = String(item.sku || '').trim();
    if (!/^\d+$/.test(sku)) return;
    if (retired[sku]) { retiredSkipped++; return; }
    const existed = skuMap[sku] !== undefined;
    const index = ensureRow(sku);
    if (existed) matched++; else inserted++;
    const row = rows[index];
    fieldsFilled += setBlank(row, '거래처', item.supplier) ? 1 : 0;
    fieldsFilled += setBlank(row, '성별', normalizeLegacyGender_(item.gender)) ? 1 : 0;
    fieldsFilled += setBlank(row, '카테고리', item.category) ? 1 : 0;
    fieldsFilled += setBlank(row, '모델명/품번', item.model) ? 1 : 0;
    fieldsFilled += setBlank(row, '모델SKU', item.modelSku) ? 1 : 0;
    fieldsFilled += setBlank(row, '상품명', item.name) ? 1 : 0;
    fieldsFilled += setBlank(row, '색상', item.color) ? 1 : 0;
    fieldsFilled += setBlank(row, '치수', item.dimensions) ? 1 : 0;
    fieldsFilled += setBlank(row, '원가(부가세포함)', item.cost) ? 1 : 0;
    fieldsFilled += setBlank(row, '쿠팡 판매가', item.salePrice) ? 1 : 0;
    fieldsFilled += setBlank(row, '공급가', item.supplyPrice) ? 1 : 0;
    fieldsFilled += setBlank(row, '발주가능상태', item.status) ? 1 : 0;
    fieldsFilled += setBlank(row, '제품링크', item.productLink) ? 1 : 0;
    fieldsFilled += setBlank(row, '바코드', item.barcode) ? 1 : 0;
    const warehouse = String(item.warehouse || '').trim();
    if (warehouse && !String(row[dbColumn_('창고번호')] || '').trim()) { row[dbColumn_('창고번호')] = warehouse; fieldsFilled++; }
    const cost = number_(row[dbColumn_('원가(부가세포함)')]);
    const supply = number_(row[dbColumn_('공급가')]);
    if (!String(row[dbColumn_('마진')] || '').trim() && (cost || supply)) row[dbColumn_('마진')] = supply - cost;
  });

  const finalResult = dedupeProductDbRows_(rows);
  writeDbMatrix_(db, finalResult.rows);
  normalizeRecentInboundDates_(db);
  refreshPurchasePrintProductLinks_(ss, db);
  return json_({ ok: true, matched: matched, inserted: inserted, fieldsFilled: fieldsFilled, total: finalResult.rows.length,
    retiredSkipped: retiredSkipped, removedRetired: removedRetired,
    duplicatesRemoved: deduped.removed + finalResult.removed });
}

function importCoupangExtract_(db, items) {
  const rowCount = Math.max(0, db.getLastRow() - 1);
  if (!rowCount) return json_({ ok: true, matched: 0, productLinkUpdated: 0, exposurePriceUpdated: 0, stockStatusUpdated: 0, missing: 0 });

  const skuColumn = dbColumn_('SKU ID');
  const optionIdColumn = dbColumn_('옵션ID');
  const productLinkColumn = dbColumn_('제품링크');
  const exposurePriceColumn = dbColumn_('쿠팡 노출가');
  const stockStatusColumn = dbColumn_('쿠팡재고');
  const skus = db.getRange(2, skuColumn + 1, rowCount, 1).getDisplayValues().flat();
  const optionIds = db.getRange(2, optionIdColumn + 1, rowCount, 1).getDisplayValues().flat();
  const productLinkRange = db.getRange(2, productLinkColumn + 1, rowCount, 1);
  const productLinkValues = productLinkRange.getValues();
  const priceRange = db.getRange(2, exposurePriceColumn + 1, rowCount, 1);
  const priceValues = priceRange.getValues();
  const stockStatusRange = db.getRange(2, stockStatusColumn + 1, rowCount, 1);
  const stockStatusValues = stockStatusRange.getValues();
  const skuRows = {};
  const optionRows = {};
  skus.forEach((sku, index) => { const key = normalizeSkuId_(sku); if (key) skuRows[key] = index; });
  optionIds.forEach((optionId, index) => { const key = normalizeSkuId_(optionId); if (key) optionRows[key] = index; });

  let matched = 0;
  let productLinkUpdated = 0;
  let exposurePriceUpdated = 0;
  let stockStatusUpdated = 0;
  let missing = 0;
  const handled = {};
  (Array.isArray(items) ? items : []).forEach(item => {
    const sku = normalizeSkuId_(item.sku);
    const optionId = normalizeSkuId_(item.optionId);
    const index = sku && skuRows[sku] !== undefined ? skuRows[sku]
      : optionId && optionRows[optionId] !== undefined ? optionRows[optionId] : undefined;
    if (index === undefined) { missing++; return; }
    if (!handled[index]) { handled[index] = true; matched++; }
    const productLink = String(item.productLink || '').trim();
    if (productLink && String(productLinkValues[index][0] || '').trim() !== productLink) {
      productLinkValues[index][0] = productLink;
      productLinkUpdated++;
    }
    const exposurePrice = number_(item.exposurePrice);
    if (exposurePrice > 0) {
      if (number_(priceValues[index][0]) !== exposurePrice) exposurePriceUpdated++;
      priceValues[index][0] = exposurePrice;
    }
    const stockStatus = String(item.stockStatus || '').trim();
    if (stockStatus && String(stockStatusValues[index][0] || '').trim() !== stockStatus) {
      stockStatusValues[index][0] = stockStatus;
      stockStatusUpdated++;
    }
  });

  productLinkRange.setValues(productLinkValues);
  priceRange.setValues(priceValues).setNumberFormat('#,##0');
  stockStatusRange.setValues(stockStatusValues);
  // 이 업로드는 기존 행의 세 필드만 쓰며 행 추가·삭제·정렬을 하지 않습니다.
  return json_({ ok: true, matched: matched, productLinkUpdated: productLinkUpdated,
    exposurePriceUpdated: exposurePriceUpdated, stockStatusUpdated: stockStatusUpdated, missing: missing });
}

function importInboundSummary_(ss, db, data) {
  const history = getOrCreateSheet_(ss, INBOUND_HISTORY_SHEET);
  syncInboundHistoryHeaders_(history);
  history.hideSheet();
  const datasets = Array.isArray(data.datasets) ? data.datasets : [{ fingerprint: data.fingerprint, items: data.items || [] }];
  const existingByFingerprint = {};
  if (history.getLastRow() > 1) {
    history.getRange(2, 1, history.getLastRow() - 1, 2).getDisplayValues().forEach((row, index) => {
      const fingerprint = String(row[0] || '').trim();
      if (!fingerprint) return;
      const entry = existingByFingerprint[fingerprint] || { rows: [], hasPo: false };
      entry.rows.push(index + 2);
      if (String(row[1] || '').trim()) entry.hasPo = true;
      existingByFingerprint[fingerprint] = entry;
    });
  }
  const now = new Date();
  const incoming = [];
  let importedDatasets = 0;
  let skippedDatasets = 0;
  let upgradedDatasets = 0;
  const upgradeRowsToClear = [];
  datasets.forEach(dataset => {
    const fingerprint = String(dataset.fingerprint || '').trim();
    if (!fingerprint) return;
    const items = Array.isArray(dataset.items) ? dataset.items : [];
    const incomingHasPo = items.some(item => String(item.po || '').trim());
    const existing = existingByFingerprint[fingerprint];
    if (existing) {
      if (!existing.hasPo && incomingHasPo) {
        // 같은 파일을 새 파서로 다시 올렸을 때 과거의 발주번호 없는 요약행만 비우고 발주번호가
        // 포함된 요약으로 교체한다. 행 삭제/정렬은 하지 않으며 같은 파일을 이중 합산하지 않는다.
        existing.rows.forEach(rowNumber => upgradeRowsToClear.push(rowNumber));
        upgradedDatasets++;
      } else { skippedDatasets++; return; }
    }
    importedDatasets++;
    existingByFingerprint[fingerprint] = { rows: [], hasPo: incomingHasPo };
    items.forEach(item => {
      if (!String(item.sku || '').trim()) return;
      incoming.push([
        fingerprint, String(item.po || ''), String(item.expectedDate || ''), String(item.sku || ''), String(item.name || ''),
        number_(item.totalInbound), number_(item.outbound), number_(item.netInbound), String(item.lastDate || ''),
        String(item.previousSupplyDate || ''), number_(item.previousSupplyPrice),
        String(item.latestSupplyDate || item.lastDate || ''), number_(item.latestSupplyPrice), now
      ]);
    });
  });
  if (!importedDatasets) {
    const tracking = applyInventoryTracking_(ss, db);
    return json_({ ok: true, skipped: true, importedDatasets: 0, skippedDatasets: skippedDatasets,
      upgradedDatasets: upgradedDatasets, cumulativeInboundUpdated: tracking.inboundUpdated, missingUpdated: tracking.missingUpdated });
  }
  const appendStartRow = history.getLastRow() + 1;
  const upgradeSnapshots = upgradeRowsToClear.map(rowNumber => ({ rowNumber: rowNumber,
    values: history.getRange(rowNumber, 1, 1, INBOUND_HISTORY_HEADERS.length).getValues()[0] }));
  try {
    if (incoming.length) history.getRange(appendStartRow, 1, incoming.length, INBOUND_HISTORY_HEADERS.length).setValues(incoming);
    upgradeRowsToClear.forEach(rowNumber => history.getRange(rowNumber, 1, 1, INBOUND_HISTORY_HEADERS.length).clearContent());
  } catch (error) {
    if (incoming.length) history.getRange(appendStartRow, 1, incoming.length, INBOUND_HISTORY_HEADERS.length).clearContent();
    upgradeSnapshots.forEach(snapshot => history.getRange(snapshot.rowNumber, 1, 1, INBOUND_HISTORY_HEADERS.length).setValues([snapshot.values]));
    throw error;
  }

  const tracking = applyInventoryTracking_(ss, db);
  return json_({ ok: true, skipped: false, imported: incoming.length, importedDatasets: importedDatasets,
    skippedDatasets: skippedDatasets, upgradedDatasets: upgradedDatasets, cumulativeInboundUpdated: tracking.inboundUpdated,
    missingUpdated: tracking.missingUpdated, unmatchedSkus: tracking.unmatchedSkus });
}

function dateOnlyText_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, Session.getScriptTimeZone() || 'Asia/Seoul', 'yyyy/MM/dd');
  }
  const text = String(value || '').trim();
  const match = text.match(/(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})/);
  if (match) return match[1] + '/' + String(match[2]).padStart(2, '0') + '/' + String(match[3]).padStart(2, '0');
  const parsed = new Date(text);
  if (text && !isNaN(parsed.getTime())) return Utilities.formatDate(parsed, Session.getScriptTimeZone() || 'Asia/Seoul', 'yyyy/MM/dd');
  return text;
}

function normalizeRecentInboundDates_(db) {
  const rowCount = Math.max(0, db.getLastRow() - 1);
  if (!rowCount) return;
  const column = dbColumn_('최근입고일') + 1;
  const range = db.getRange(2, column, rowCount, 1);
  const values = range.getValues().map(row => [dateOnlyText_(row[0])]);
  range.setValues(values).setNumberFormat('yyyy/MM/dd');
}

function purchaseDateOnly_(value) {
  const text = String(value || '').trim();
  const match = text.match(/\d{4}[\/.\-]\d{1,2}[\/.\-]\d{1,2}/);
  return match ? match[0].replace(/[.\-]/g, '/') : (text || '날짜미확인');
}

function purchaseDateNumber_(value) {
  const text = purchaseDateOnly_(value);
  const match = String(text).match(/(20\d{2})\D+(\d{1,2})\D+(\d{1,2})/);
  return match ? Number(match[1]) * 10000 + Number(match[2]) * 100 + Number(match[3]) : 99999999;
}

function purchaseDateTimeNumber_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) return value.getTime();
  const text = String(value || '');
  const match = text.match(/(20\d{2})\D+(\d{1,2})\D+(\d{1,2})(?:\D+(\d{1,2}))?(?:\D+(\d{1,2}))?/);
  if (!match) return 0;
  let hour = Number(match[4] || 0);
  if (/오후/.test(text) && hour < 12) hour += 12;
  if (/오전/.test(text) && hour === 12) hour = 0;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), hour, Number(match[5] || 0)).getTime();
}

function formatCouponIssueSheet_(sheet) {
  syncHeaders_(sheet, COUPON_ISSUE_HEADERS);
  sheet.setFrozenRows(1);
  sheet.setHiddenGridlines(true);
  sheet.getRange(1, 1, 1, COUPON_ISSUE_HEADERS.length)
    .setFontWeight('bold').setFontColor('#ffffff').setBackground('#4f6258').setHorizontalAlignment('center');
  sheet.setColumnWidth(1, 120);
  sheet.setColumnWidth(2, 145);
  sheet.setColumnWidth(3, 420);
  if (sheet.getLastRow() > 1) {
    sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).setNumberFormat('yyyy/MM/dd');
    sheet.getRange(2, 2, sheet.getLastRow() - 1, 1).setNumberFormat('@');
    sheet.getRange(2, 1, sheet.getLastRow() - 1, COUPON_ISSUE_HEADERS.length).setVerticalAlignment('middle').setWrap(true);
    sheet.setRowHeights(2, sheet.getLastRow() - 1, 30);
  }
}

function ensureWeeklyCouponTrigger_(ss) {
  PropertiesService.getDocumentProperties().setProperty('couponSpreadsheetId', ss.getId());
  const handler = 'updateWeeklyCouponIssue';
  const exists = ScriptApp.getProjectTriggers().some(trigger => trigger.getHandlerFunction() === handler);
  if (!exists) {
    ScriptApp.newTrigger(handler).timeBased().onWeekDay(ScriptApp.WeekDay.FRIDAY).atHour(9).create();
  }
}

/** 매주 금요일 오전 9시에 실행됩니다. 수동 실행해도 이번 주 자료를 즉시 갱신합니다. */
function updateWeeklyCouponIssue() {
  const props = PropertiesService.getDocumentProperties();
  const spreadsheetId = props.getProperty('couponSpreadsheetId');
  const ss = spreadsheetId ? SpreadsheetApp.openById(spreadsheetId) : SpreadsheetApp.getActiveSpreadsheet();
  return updateWeeklyCouponIssue_(ss, new Date());
}

function updateWeeklyCouponIssue_(ss, referenceDate) {
  if (!ss) throw new Error('쿠폰발행 대상 Google 시트를 찾을 수 없습니다.');
  const history = ss.getSheetByName(PO_HISTORY_SHEET);
  const sheet = getOrCreateSheet_(ss, COUPON_ISSUE_SHEET);
  formatCouponIssueSheet_(sheet);
  if (!history || history.getLastRow() < 2) return { added: 0, updated: 0, total: Math.max(0, sheet.getLastRow() - 1) };

  const now = referenceDate instanceof Date ? new Date(referenceDate.getTime()) : new Date();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
  const dateNumber = date => Number(Utilities.formatDate(date, Session.getScriptTimeZone() || 'Asia/Seoul', 'yyyyMMdd'));
  const start = dateNumber(monday);
  const end = dateNumber(sunday);

  const existing = sheet.getLastRow() > 1
    ? sheet.getRange(2, 1, sheet.getLastRow() - 1, COUPON_ISSUE_HEADERS.length).getValues() : [];
  const rows = [];
  const skuMap = {};
  existing.forEach(row => {
    const sku = String(row[1] || '').trim();
    if (!sku) return;
    const normalized = [dateOnlyText_(row[0]), sku, cleanText_(row[2])];
    if (skuMap[sku] === undefined) { skuMap[sku] = rows.length; rows.push(normalized); }
    else if (purchaseDateNumber_(normalized[0]) > purchaseDateNumber_(rows[skuMap[sku]][0])) rows[skuMap[sku]] = normalized;
  });

  let added = 0;
  let updated = 0;
  const historyRows = history.getRange(2, 1, history.getLastRow() - 1, PO_HISTORY_HEADERS.length).getValues();
  historyRows.forEach(row => {
    const expectedDate = dateOnlyText_(row[7]);
    const expectedNumber = purchaseDateNumber_(expectedDate);
    const sku = String(row[2] || '').trim();
    if (!sku || expectedNumber < start || expectedNumber > end) return;
    const next = [expectedDate, sku, cleanText_(row[5])];
    const index = skuMap[sku];
    if (index === undefined) { skuMap[sku] = rows.length; rows.push(next); added++; }
    else {
      const before = rows[index];
      if (String(before[0]) !== expectedDate || String(before[2]) !== String(next[2])) { rows[index] = next; updated++; }
    }
  });

  rows.sort((a, b) => purchaseDateNumber_(b[0]) - purchaseDateNumber_(a[0]) || String(a[1]).localeCompare(String(b[1])));
  const oldCount = Math.max(0, sheet.getLastRow() - 1);
  if (oldCount) sheet.getRange(2, 1, oldCount, COUPON_ISSUE_HEADERS.length).clearContent();
  if (rows.length) sheet.getRange(2, 1, rows.length, COUPON_ISSUE_HEADERS.length).setValues(rows);
  formatCouponIssueSheet_(sheet);
  return { added: added, updated: updated, total: rows.length, weekStart: dateOnlyText_(monday), weekEnd: dateOnlyText_(sunday) };
}

function productDisplayName_(row, fallback) {
  if (!row) return String(fallback || '');
  const title = String(row[dbColumn_('상품명')] || '').trim();
  const titleNormalized = normalizeSkuMatchText_(title);
  const extras = [row[dbColumn_('색상')], row[dbColumn_('주얼리사이즈')]].map(value => String(value || '').trim())
    .filter(value => value && !titleNormalized.includes(normalizeSkuMatchText_(value)));
  return [title].concat(extras).filter(Boolean).join(' · ');
}

function purchaseProductMap_(db) {
  const productMap = {};
  const rowCount = Math.max(0, db.getLastRow() - 1);
  if (!rowCount) return productMap;
  const rows = dbMatrix_(db);
  const skuValues = db.getRange(2, dbColumn_('SKU ID') + 1, rowCount, 1).getDisplayValues();
  const warehouseValues = db.getRange(2, dbColumn_('창고번호') + 1, rowCount, 1).getDisplayValues();
  const barcodeValues = db.getRange(2, dbColumn_('바코드') + 1, rowCount, 1).getDisplayValues();
  rows.forEach((row, index) => {
    const sku = String(skuValues[index][0] || '').trim();
    row[dbColumn_('SKU ID')] = sku;
    row[dbColumn_('창고번호')] = warehouseValues[index][0];
    row[dbColumn_('바코드')] = barcodeValues[index][0];
    if (sku) productMap[sku] = row;
  });
  return productMap;
}

/** 제품DB의 최신 SKU 연결값을 기존 발주서 출력행에 즉시 다시 반영합니다. */
function refreshPurchasePrintProductLinks_(ss, db) {
  const sheet = ss.getSheetByName(PO_PICKING_SHEET);
  if (!sheet || sheet.getLastRow() < 3) return 0;
  const productMap = purchaseProductMap_(db);
  const rowCount = sheet.getLastRow() - 2;
  const dataRange = sheet.getRange(3, 1, rowCount, PO_PICKING_HEADERS.length);
  const values = dataRange.getValues();
  const displays = dataRange.getDisplayValues();
  const runs = [];
  let currentRun = null;
  const registeredCells = [];
  const missingCells = [];
  let updated = 0;
  displays.forEach((displayRow, index) => {
    const sku = String(displayRow[5] || '').trim();
    if (!sku) { currentRun = null; return; }
    if (!currentRun || currentRun.end !== index - 1) {
      currentRun = { start: index, end: index };
      runs.push(currentRun);
    } else currentRun.end = index;
    const product = productMap[sku];
    const rowNumber = index + 3;
    const warehouse = product ? String(product[dbColumn_('창고번호')] || '').trim() : '';
    values[index][4] = warehouse || '미등록';
    (warehouse ? registeredCells : missingCells).push('E' + rowNumber);
    if (product) {
      values[index][6] = productDisplayName_(product, displayRow[6]);
      values[index][7] = String(product[dbColumn_('바코드')] || '');
      values[index][8] = number_(product[dbColumn_('원가(부가세포함)')]);
      values[index][12] = String(product[dbColumn_('거래처')] || '');
      updated++;
    }
  });
  // 합배송 제목행은 병합되어 있으므로 실제 SKU 데이터행 묶음만 일괄 기록합니다.
  runs.forEach(run => {
    const startRow = run.start + 3;
    const length = run.end - run.start + 1;
    const rows = values.slice(run.start, run.end + 1);
    sheet.getRange(startRow, 5, length, 1).setValues(rows.map(row => [row[4]]));
    sheet.getRange(startRow, 7, length, 3).setValues(rows.map(row => row.slice(6, 9)));
    sheet.getRange(startRow, 13, length, 1).setValues(rows.map(row => [row[12]]));
  });
  if (registeredCells.length) sheet.getRangeList(registeredCells).setBackground(null);
  if (missingCells.length) sheet.getRangeList(missingCells).setBackground('#f4cccc');
  return updated;
}

function inboundTrackingTotals_(ss) {
  const history = ss.getSheetByName(INBOUND_HISTORY_SHEET);
  const totals = {};
  if (!history || history.getLastRow() < 2) return totals;
  const columnCount = history.getLastColumn();
  const headers = history.getRange(1, 1, 1, columnCount).getDisplayValues()[0].map(value => String(value || '').trim());
  const indexOf = names => {
    for (const name of names) { const index = headers.indexOf(name); if (index >= 0) return index; }
    return -1;
  };
  const columns = {
    po: indexOf(['발주번호']), expectedDate: indexOf(['입고예정일']), sku: indexOf(['SKU ID']),
    inbound: indexOf(['입고수량','총입고']), outbound: indexOf(['반출']), lastDate: indexOf(['최근입고일']),
    previousSupplyDate: indexOf(['이전공급가일']), previousSupplyPrice: indexOf(['이전공급가']),
    latestSupplyDate: indexOf(['최근공급가일']), latestSupplyPrice: indexOf(['최근공급가'])
  };
  if (columns.sku < 0 || columns.inbound < 0 || columns.outbound < 0) return totals;
  const range = history.getRange(2, 1, history.getLastRow() - 1, columnCount);
  const values = range.getValues();
  const displays = range.getDisplayValues();
  values.forEach((row, rowIndex) => {
    const display = displays[rowIndex];
    const sku = normalizeSkuId_(display[columns.sku]);
    if (!sku) return;
    const inbound = number_(row[columns.inbound]);
    const outbound = number_(row[columns.outbound]);
    const net = inbound - outbound;
    const po = columns.po >= 0 ? String(display[columns.po] || '').trim() : '';
    const current = totals[sku] || { inbound: 0, outbound: 0, unassignedNet: 0, byPo: {}, lastDate: '', prices: [] };
    current.inbound += inbound;
    current.outbound += outbound;
    if (po) current.byPo[po] = number_(current.byPo[po]) + net;
    else current.unassignedNet += net;
    const inboundDate = columns.lastDate >= 0 ? dateOnlyText_(row[columns.lastDate]) : '';
    if (inboundDate && inboundDate > current.lastDate) current.lastDate = inboundDate;
    if (columns.previousSupplyPrice >= 0 && number_(row[columns.previousSupplyPrice]) > 0) {
      current.prices.push({ date: dateOnlyText_((columns.previousSupplyDate >= 0 && row[columns.previousSupplyDate]) || inboundDate), price: number_(row[columns.previousSupplyPrice]) });
    }
    if (columns.latestSupplyPrice >= 0 && number_(row[columns.latestSupplyPrice]) > 0) {
      current.prices.push({ date: dateOnlyText_((columns.latestSupplyDate >= 0 && row[columns.latestSupplyDate]) || inboundDate), price: number_(row[columns.latestSupplyPrice]) });
    }
    totals[sku] = current;
  });
  Object.keys(totals).forEach(sku => {
    const item = totals[sku];
    item.net = Math.max(0, item.inbound - item.outbound);
    item.unassignedNet = Math.max(0, item.unassignedNet);
    Object.keys(item.byPo).forEach(po => { item.byPo[po] = Math.max(0, number_(item.byPo[po])); });
    item.prices.sort((a, b) => purchaseDateNumber_(a.date) - purchaseDateNumber_(b.date));
    item.latestPrice = item.prices.length ? item.prices[item.prices.length - 1].price : 0;
    item.previousPrice = item.prices.length > 1 ? item.prices[item.prices.length - 2].price : 0;
  });
  return totals;
}

function purchaseTrackingTotals_(ss, inboundTotals) {
  const history = ss.getSheetByName(PO_HISTORY_SHEET);
  const grouped = {};
  if (!history || history.getLastRow() < 2) return grouped;
  const rows = history.getRange(2, 1, history.getLastRow() - 1, PO_HISTORY_HEADERS.length).getValues();
  rows.forEach(row => {
    const sku = normalizeSkuId_(row[2]);
    if (!sku) return;
    const status = String(row[4] || '').trim();
    if (/취소|반려|무효/.test(status)) return;
    // 확정수량 0을 원래 발주수량으로 되살리지 않는다. 미확정 빈 셀만 발주수량을 사용한다.
    const orderQty = String(row[10] == null ? '' : row[10]).trim() === '' ? number_(row[9]) : number_(row[10]);
    if (orderQty <= 0) return;
    const item = grouped[sku] || { entries: [], recentOrderDate: '' };
    const orderDate = dateOnlyText_(row[8]);
    const expectedDate = dateOnlyText_(row[7]) || purchaseDateOnly_(row[7]);
    item.entries.push({ key: String(row[0] || ''), po: String(row[1] || '').trim(), qty: orderQty,
      reportedInbound: Math.max(0, number_(row[11])), expectedDate: expectedDate, orderDate: orderDate });
    if (orderDate && orderDate > item.recentOrderDate) item.recentOrderDate = orderDate;
    grouped[sku] = item;
  });
  Object.keys(grouped).forEach(sku => {
    const item = grouped[sku];
    item.entries.sort((a, b) => purchaseDateNumber_(a.expectedDate) - purchaseDateNumber_(b.expectedDate)
      || purchaseDateNumber_(a.orderDate) - purchaseDateNumber_(b.orderDate) || a.key.localeCompare(b.key));
    const inbound = inboundTotals[sku] || { unassignedNet: 0, byPo: {} };
    const reportedByPo = {};
    item.entries.forEach(entry => {
      if (entry.po) reportedByPo[entry.po] = number_(reportedByPo[entry.po]) + number_(entry.reportedInbound);
    });
    const inboundByPo = {};
    Object.keys(Object.assign({}, reportedByPo, inbound.byPo || {})).forEach(po => {
      // _입고요약에 발주번호가 있으면 반출까지 반영한 순입고를 우선하고, 아직 발주번호가 없는
      // 과거 데이터에 한해서만 _발주이력의 발주별 입고수량을 안전한 대체값으로 사용한다.
      inboundByPo[po] = Object.prototype.hasOwnProperty.call(inbound.byPo || {}, po)
        ? number_((inbound.byPo || {})[po]) : number_(reportedByPo[po]);
    });
    const reportedTotal = Object.keys(reportedByPo).reduce((sum, po) => sum + number_(reportedByPo[po]), 0);
    const distinctPo = Array.from(new Set(item.entries.map(entry => entry.po).filter(Boolean)));
    const unassignedRemainder = Math.max(0, number_(inbound.unassignedNet) - reportedTotal);
    // 발주번호 없는 실입고는 후보 발주번호가 하나일 때만 안전하게 사용한다. 같은 SKU가 여러
    // 발주번호에 있으면 임의 FIFO 배분하지 않고 미입고를 유지해 수동 확인 대상으로 남긴다.
    const safeUnassigned = distinctPo.length === 1 || item.entries.length === 1;
    let unassignedInbound = safeUnassigned ? unassignedRemainder : 0;
    item.ambiguousUnassignedInbound = safeUnassigned ? 0 : unassignedRemainder;
    const missingByDate = {};
    const dateOrder = [];
    item.missingTotal = 0;
    item.entries.forEach(entry => {
      const exactAvailable = entry.po ? number_(inboundByPo[entry.po]) : 0;
      const exactFulfilled = Math.min(entry.qty, exactAvailable);
      if (entry.po) inboundByPo[entry.po] = exactAvailable - exactFulfilled;
      const pooledFulfilled = Math.min(entry.qty - exactFulfilled, unassignedInbound);
      unassignedInbound -= pooledFulfilled;
      const fulfilled = exactFulfilled + pooledFulfilled;
      const missing = Math.max(0, entry.qty - fulfilled);
      item.missingTotal += missing;
      if (!missing) return;
      const date = entry.expectedDate || '입고일 미확인';
      if (missingByDate[date] === undefined) { missingByDate[date] = 0; dateOrder.push(date); }
      missingByDate[date] += missing;
    });
    // 제품DB의 "미입고"는 수량 열이므로 예정일 문구가 아닌 숫자 합계만 기록한다.
    // 예정일별 잔량은 계산 검증용 보조정보로만 보존한다.
    item.missingText = dateOrder.map(date => date + ' · ' + missingByDate[date] + '개').join('\n');
    item.missingTotal = Math.max(0, number_(item.missingTotal));
  });
  return grouped;
}

/** 현재고와 상품 기본정보는 건드리지 않고 입고·발주 추적 열만 갱신합니다. */
function applyInventoryTracking_(ss, db) {
  const rowCount = Math.max(0, db.getLastRow() - 1);
  if (!rowCount) return { inboundUpdated: 0, missingUpdated: 0, unmatchedSkus: 0 };
  const inboundTotals = inboundTrackingTotals_(ss);
  const purchaseTotals = purchaseTrackingTotals_(ss, inboundTotals);
  const skuValues = db.getRange(2, dbColumn_('SKU ID') + 1, rowCount, 1).getDisplayValues();
  const skuMap = {};
  skuValues.forEach((row, index) => { const sku = normalizeSkuId_(row[0]); if (sku) skuMap[sku] = index; });
  const names = ['누적입고','미입고','최근발주일','최근입고일','이전쿠팡공급가','최근쿠팡공급가','공급가차이','공급가확인'];
  const columns = {};
  const originals = {};
  names.forEach(name => {
    const current = db.getRange(2, dbColumn_(name) + 1, rowCount, 1).getValues();
    originals[name] = current.map(row => [row[0]]);
    columns[name] = current.map(row => [row[0]]);
  });
  // 미입고는 현재 발주·실입고 비교 결과가 있을 때만 표시하고 과거 숫자값은 남기지 않습니다.
  columns['미입고'].forEach(row => { row[0] = ''; });
  columns['최근발주일'].forEach(row => { row[0] = ''; });
  let inboundUpdated = 0;
  let missingUpdated = 0;
  const unmatched = {};
  Object.keys(inboundTotals).forEach(sku => {
    const index = skuMap[sku];
    if (index === undefined) { unmatched[sku] = true; return; }
    const item = inboundTotals[sku];
    columns['누적입고'][index][0] = item.net;
    columns['최근입고일'][index][0] = item.lastDate;
    columns['이전쿠팡공급가'][index][0] = item.previousPrice || '';
    columns['최근쿠팡공급가'][index][0] = item.latestPrice || '';
    columns['공급가차이'][index][0] = item.latestPrice && item.previousPrice ? item.latestPrice - item.previousPrice : '';
    columns['공급가확인'][index][0] = item.latestPrice && item.previousPrice ? (item.latestPrice === item.previousPrice ? '일치' : '확인필요') : '기준없음';
    inboundUpdated++;
  });
  Object.keys(purchaseTotals).forEach(sku => {
    const index = skuMap[sku];
    if (index === undefined) { unmatched[sku] = true; return; }
    columns['미입고'][index][0] = purchaseTotals[sku].missingTotal;
    columns['최근발주일'][index][0] = purchaseTotals[sku].recentOrderDate;
    missingUpdated++;
  });
  names.forEach(name => {
    const column = dbColumn_(name) + 1;
    let runStart = -1;
    const flushRun = endExclusive => {
      if (runStart < 0) return;
      const length = endExclusive - runStart;
      db.getRange(runStart + 2, column, length, 1).setValues(columns[name].slice(runStart, endExclusive));
      runStart = -1;
    };
    for (let index = 0; index < rowCount; index++) {
      const before = trackingComparableValue_(name, originals[name][index][0]);
      const after = trackingComparableValue_(name, columns[name][index][0]);
      if (before !== after && runStart < 0) runStart = index;
      if (before === after) flushRun(index);
    }
    flushRun(rowCount);
    const range = db.getRange(2, column, rowCount, 1);
    if (name === '누적입고' || name === '미입고' || ['이전쿠팡공급가','최근쿠팡공급가','공급가차이'].includes(name)) range.setNumberFormat('#,##0');
    if (name === '최근발주일' || name === '최근입고일') range.setNumberFormat('yyyy/MM/dd');
  });
  return { inboundUpdated: inboundUpdated, missingUpdated: missingUpdated, unmatchedSkus: Object.keys(unmatched).length };
}

function trackingComparableValue_(name, value) {
  if (value instanceof Date) return dateOnlyText_(value);
  if (['누적입고','이전쿠팡공급가','최근쿠팡공급가','공급가차이'].includes(name)) {
    const text = String(value == null ? '' : value).trim();
    return text === '' ? '' : String(number_(value));
  }
  return String(value == null ? '' : value).replace(/\r\n/g, '\n').trim();
}

function createPurchasePrint_(ss, productMap, items) {
  const groups = {};
  (Array.isArray(items) ? items : []).forEach(item => {
    const date = purchaseDateOnly_(item.expectedDate);
    const center = String(item.center || '').trim() || '센터미확인';
    const key = date + '|' + center;
    if (!groups[key]) groups[key] = { date: date, center: center, items: [] };
    groups[key].items.push(item);
  });

  const legacyPicking = ss.getSheetByName('발주피킹');
  if (legacyPicking && !ss.getSheetByName(PO_PICKING_SHEET)) legacyPicking.setName(PO_PICKING_SHEET);
  const pickingSheet = getOrCreateSheet_(ss, PO_PICKING_SHEET);
  pickingSheet.getDataRange().breakApart();
  pickingSheet.clear();
  pickingSheet.getRange(1, 1, 1, PO_PICKING_HEADERS.length).merge().setValue('발주서 출력 · 오늘 이후 입고예정일 빠른순')
    .setFontSize(15).setFontWeight('bold').setFontColor('#ffffff').setBackground('#1f4e78').setHorizontalAlignment('center');
  pickingSheet.getRange(2, 1, 1, PO_PICKING_HEADERS.length).setValues([PO_PICKING_HEADERS])
    .setFontWeight('bold').setFontColor('#ffffff').setBackground('#4472c4').setHorizontalAlignment('center').setWrap(true);

  const pickingValues = [];
  const pickingGroupRows = [];
  const pickingTotalRows = [];
  const pickingDataRows = [];
  const missingWarehouseRanges = [];
  let missingWarehouse = 0;
  const today = Number(Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd'));
  const sortedGroupKeys = Object.keys(groups).sort((left, right) => {
    const leftDate = purchaseDateNumber_(groups[left].date);
    const rightDate = purchaseDateNumber_(groups[right].date);
    const leftUnknown = leftDate >= 99999999;
    const rightUnknown = rightDate >= 99999999;
    if (leftUnknown !== rightUnknown) return leftUnknown ? 1 : -1;
    const leftUpcoming = leftDate >= today;
    const rightUpcoming = rightDate >= today;
    if (leftUpcoming !== rightUpcoming) return leftUpcoming ? -1 : 1;
    if (leftDate !== rightDate) return leftUpcoming ? leftDate - rightDate : rightDate - leftDate;
    return String(groups[left].center).localeCompare(String(groups[right].center));
  });
  sortedGroupKeys.forEach(key => {
    const group = groups[key];
    const groupLabel = group.date + ' · ' + group.center;
    pickingGroupRows.push(pickingValues.length + 3);
    pickingValues.push(['합배송 묶음: ' + groupLabel,'','','','','','','','','','','','']);
    let orderTotal = 0;
    let confirmedTotal = 0;
    group.items.sort((a, b) => purchaseDateTimeNumber_(b.orderDate) - purchaseDateTimeNumber_(a.orderDate)
      || String(b.po || '').localeCompare(String(a.po || '')) || String(a.sku || '').localeCompare(String(b.sku || ''))).forEach(item => {
      const sku = String(item.sku || '').trim();
      const product = productMap[sku];
      const warehouse = product ? String(product[dbColumn_('창고번호')] || '') : '';
      if (!warehouse) missingWarehouse++;
      const orderQuantity = number_(item.orderQty);
      const availableQuantity = number_(item.confirmedQty);
      orderTotal += orderQuantity;
      confirmedTotal += availableQuantity;
      const sheetRow = pickingValues.length + 3;
      pickingDataRows.push(sheetRow);
      if (!warehouse) missingWarehouseRanges.push('E' + sheetRow);
      pickingValues.push([
        group.center,String(item.po || ''),String(item.orderDate || ''),group.date,warehouse || '미등록',sku,
        productDisplayName_(product, item.name),String(item.barcode || (product ? product[dbColumn_('바코드')] : '') || ''),
        product ? number_(product[dbColumn_('원가(부가세포함)')]) : 0,number_(item.purchasePrice),orderQuantity,availableQuantity,
        product ? String(product[dbColumn_('거래처')] || '') : ''
      ]);
    });
    pickingTotalRows.push(pickingValues.length + 3);
    pickingValues.push([groupLabel + ' 합계','','','','','','','','','',orderTotal,confirmedTotal,'']);
  });

  if (pickingValues.length) {
    ensureSheetSize_(pickingSheet, pickingValues.length + 2, PO_PICKING_HEADERS.length);
    pickingSheet.getRange(3, 1, pickingValues.length, PO_PICKING_HEADERS.length).setValues(pickingValues);
    pickingSheet.setRowHeights(3, pickingValues.length, 28);
  }
  pickingGroupRows.forEach(row => {
    pickingSheet.getRange(row, 1, 1, PO_PICKING_HEADERS.length).merge().setBackground('#d9eaf7').setFontWeight('bold').setFontSize(12);
    pickingSheet.setRowHeight(row, 28);
  });
  pickingTotalRows.forEach(row => {
    pickingSheet.getRange(row, 1, 1, PO_PICKING_HEADERS.length).setBackground('#e2f0d9').setFontWeight('bold');
    pickingSheet.setRowHeight(row, 28);
  });
  if (missingWarehouseRanges.length) pickingSheet.getRangeList(missingWarehouseRanges).setBackground('#f4cccc');
  pickingSheet.setFrozenRows(2);
  pickingSheet.setHiddenGridlines(true);
  [95,105,125,95,85,115,330,120,80,80,75,115,95].forEach((width, index) => pickingSheet.setColumnWidth(index + 1, width));
  if (pickingValues.length) {
    const printRange = pickingSheet.getRange(3, 1, pickingValues.length, PO_PICKING_HEADERS.length);
    printRange.setVerticalAlignment('middle').setWrap(true).setFontSize(9)
      .setBorder(true,true,true,true,true,true,'#b7b7b7',SpreadsheetApp.BorderStyle.SOLID);
    pickingSheet.getRange(3, 1, pickingValues.length, 6).setHorizontalAlignment('center');
    pickingSheet.getRange(3, 8, pickingValues.length, 6).setHorizontalAlignment('center');
    pickingSheet.getRange(3, 7, pickingValues.length, 1).setHorizontalAlignment('left');
    pickingSheet.getRange(3, 6, pickingValues.length, 1).setNumberFormat('@');
    pickingSheet.getRange(3, 8, pickingValues.length, 1).setNumberFormat('@');
    pickingSheet.getRange(3, 9, pickingValues.length, 4).setNumberFormat('#,##0');
  }

  const shipmentSheet = getOrCreateSheet_(ss, PO_SHIPMENT_SHEET);
  shipmentSheet.getDataRange().breakApart();
  shipmentSheet.clear();
  shipmentSheet.getRange(1, 1, 1, PO_SHIPMENT_HEADERS.length).merge().setValue('쉽먼트전송 · 오늘 이후 입고예정일 빠른순')
    .setFontSize(15).setFontWeight('bold').setFontColor('#ffffff').setBackground('#7f6000').setHorizontalAlignment('center');
  shipmentSheet.getRange(2, 1, 1, PO_SHIPMENT_HEADERS.length).setValues([PO_SHIPMENT_HEADERS])
    .setFontWeight('bold').setFontColor('#ffffff').setBackground('#bf9000').setHorizontalAlignment('center').setWrap(true);
  const shipmentValues = [];
  sortedGroupKeys.forEach(key => {
    const group = groups[key];
    const groupLabel = group.date + ' · ' + group.center;
    group.items.sort((a, b) => String(a.po || '').localeCompare(String(b.po || '')) || String(a.sku || '').localeCompare(String(b.sku || ''))).forEach(item => {
      shipmentValues.push([groupLabel,String(item.po || ''),group.center,group.date,String(item.sku || ''),String(item.name || ''),
        number_(item.orderQty),number_(item.confirmedQty),number_(item.receivedQty),number_(item.supplyPrice),false]);
    });
  });
  if (shipmentValues.length) {
    ensureSheetSize_(shipmentSheet, shipmentValues.length + 2, PO_SHIPMENT_HEADERS.length);
    shipmentSheet.getRange(3, 1, shipmentValues.length, PO_SHIPMENT_HEADERS.length).setValues(shipmentValues).setVerticalAlignment('middle').setWrap(true);
    shipmentSheet.getRange(3, 7, shipmentValues.length, 4).setNumberFormat('#,##0');
    shipmentSheet.getRange(3, 11, shipmentValues.length, 1).insertCheckboxes();
  }
  shipmentSheet.setFrozenRows(2);
  shipmentSheet.setHiddenGridlines(true);
  [150,100,90,95,105,330,75,90,75,75,65].forEach((width, index) => shipmentSheet.setColumnWidth(index + 1, width));
  return { groups: Object.keys(groups).length, pickingRows: pickingDataRows.length, shipmentRows: shipmentValues.length, missingWarehouse: missingWarehouse, missingImage: 0 };
}

function importPurchaseOrders_(ss, db, items) {
  const history = getOrCreateSheet_(ss, PO_HISTORY_SHEET);
  syncHeaders_(history, PO_HISTORY_HEADERS);
  history.hideSheet();
  const rawExisting = history.getLastRow() > 1 ? history.getRange(2, 1, history.getLastRow() - 1, PO_HISTORY_HEADERS.length).getValues() : [];
  const centersByPo = {};
  const registerCenter = (po, center) => {
    const poText = String(po || '').trim();
    const centerText = String(center || '').trim();
    if (!poText || !centerText) return;
    if (!centersByPo[poText]) centersByPo[poText] = {};
    centersByPo[poText][centerText] = true;
  };
  rawExisting.forEach(row => registerCenter(row[1], row[3]));
  (Array.isArray(items) ? items : []).forEach(item => registerCenter(item.po, item.center));
  const uniqueCenterForPo = po => {
    const centers = Object.keys(centersByPo[String(po || '').trim()] || {});
    return centers.length === 1 ? centers[0] : '';
  };
  const existing = [];
  const keyMap = {};
  rawExisting.forEach(row => {
    const po = String(row[1] || '').trim();
    const sku = String(row[2] || '').trim();
    const center = String(row[3] || '').trim() || uniqueCenterForPo(po);
    const key = [po, sku, center].join('|');
    row[0] = key;
    row[3] = center;
    if (keyMap[key] === undefined) { keyMap[key] = existing.length; existing.push(row); }
    else existing[keyMap[key]] = row;
  });
  let inserted = 0;
  let updated = 0;
  (Array.isArray(items) ? items : []).forEach(item => {
    const po = String(item.po || '').trim();
    const sku = String(item.sku || '').trim();
    const center = String(item.center || '').trim() || uniqueCenterForPo(po);
    const key = [po, sku, center].join('|');
    if (!po || !sku) return;
    const row = [key, po, sku, center, String(item.status || ''),
      String(item.name || ''), String(item.barcode || ''), String(item.expectedDate || ''), String(item.orderDate || ''),
      number_(item.orderQty), number_(item.confirmedQty), number_(item.receivedQty), number_(item.purchasePrice),
      number_(item.supplyPrice), number_(item.tax), new Date()];
    if (keyMap[key] === undefined) { keyMap[key] = existing.length; existing.push(row); inserted++; }
    else { existing[keyMap[key]] = row; updated++; }
  });
  if (existing.length) history.getRange(2, 1, existing.length, PO_HISTORY_HEADERS.length).setValues(existing);
  if (rawExisting.length > existing.length) {
    history.getRange(existing.length + 2, 1, rawExisting.length - existing.length, PO_HISTORY_HEADERS.length).clearContent();
  }

  const tracking = applyInventoryTracking_(ss, db);
  const productMap = purchaseProductMap_(db);
  const printSummary = createPurchasePrint_(ss, productMap, items);
  const couponSummary = updateWeeklyCouponIssue_(ss, new Date());
  return json_({ ok: true, inserted: inserted, updated: updated, total: existing.length,
    shippingGroups: printSummary.groups, pickingRows: printSummary.pickingRows, shipmentRows: printSummary.shipmentRows,
    missingWarehouse: printSummary.missingWarehouse, missingImage: printSummary.missingImage,
    couponAdded: couponSummary.added, couponUpdated: couponSummary.updated, couponTotal: couponSummary.total,
    recentOrderDatesUpdated: tracking.missingUpdated, missingUpdated: tracking.missingUpdated,
    unmatchedSkus: tracking.unmatchedSkus });
}

function saveCloudDraft_(record) {
  if (!record || !record.model) return json_({ ok: false, error: 'model required' });
  const props = PropertiesService.getDocumentProperties();
  props.setProperty('draft:' + record.model, JSON.stringify(record));
  const rows = Object.keys(props.getProperties()).filter(key => key.indexOf('draft:') === 0)
    .map(key => ({ key: key, record: JSON.parse(props.getProperty(key)) }))
    .sort((a, b) => Number(b.record.savedAt || 0) - Number(a.record.savedAt || 0));
  rows.slice(20).forEach(item => props.deleteProperty(item.key));
  return json_({ ok: true });
}

function listCloudDrafts_() {
  const props = PropertiesService.getDocumentProperties();
  const drafts = Object.keys(props.getProperties()).filter(key => key.indexOf('draft:') === 0)
    .map(key => JSON.parse(props.getProperty(key)))
    .sort((a, b) => Number(b.savedAt || 0) - Number(a.savedAt || 0));
  return json_({ ok: true, drafts: drafts });
}

function deleteCloudDraft_(model) {
  PropertiesService.getDocumentProperties().deleteProperty('draft:' + model);
  return json_({ ok: true });
}

function saveQuoteQueue_(ss, record) {
  if (!record || !record.model || !record.payload) return;
  const sheet = getOrCreateSheet_(ss, QUOTE_QUEUE_SHEET);
  syncHeaders_(sheet, QUOTE_QUEUE_HEADERS);
  sheet.hideSheet();
  const model = String(record.model || '').trim();
  const row = [
    model,
    String(record.gender || '').trim(),
    String(record.category || '').trim(),
    Math.max(0, number_(record.skuCount)),
    new Date(),
    JSON.stringify(record.payload),
  ];
  // 같은 모델이 예전 오류로 여러 줄 남아 있어도 전부 제거한 뒤 최신 한 줄만 남깁니다.
  if (sheet.getLastRow() > 1) {
    const oldRows = sheet.getRange(2, 1, sheet.getLastRow() - 1, QUOTE_QUEUE_HEADERS.length).getValues();
    const kept = oldRows.filter(oldRow => String(oldRow[0] || '').trim() !== model);
    sheet.getRange(2, 1, oldRows.length, QUOTE_QUEUE_HEADERS.length).clearContent();
    if (kept.length) sheet.getRange(2, 1, kept.length, QUOTE_QUEUE_HEADERS.length).setValues(kept);
    sheet.getRange(kept.length + 2, 1, 1, QUOTE_QUEUE_HEADERS.length).setValues([row]);
  } else {
    sheet.getRange(2, 1, 1, QUOTE_QUEUE_HEADERS.length).setValues([row]);
  }
  sheet.getRange(2, 5, Math.max(1, sheet.getLastRow() - 1), 1).setNumberFormat('yyyy/MM/dd HH:mm');
}

function listQuoteQueue_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = getOrCreateSheet_(ss, QUOTE_QUEUE_SHEET);
  syncHeaders_(sheet, QUOTE_QUEUE_HEADERS);
  sheet.hideSheet();
  const rows = sheet.getLastRow() > 1
    ? sheet.getRange(2, 1, sheet.getLastRow() - 1, QUOTE_QUEUE_HEADERS.length).getValues() : [];
  const parsed = rows.map(row => {
    try {
      return { model: String(row[0] || ''), gender: String(row[1] || ''), category: String(row[2] || ''),
        skuCount: number_(row[3]), savedAt: row[4] instanceof Date ? row[4].getTime() : String(row[4] || ''),
        payload: JSON.parse(String(row[5] || '{}')) };
    } catch (error) { return null; }
  }).filter(Boolean);
  // 중복 데이터가 남아 있는 기존 시트도 가장 최근 저장본 하나만 반환합니다.
  const newestByModel = {};
  parsed.forEach(record => {
    const key = String(record.model || '').trim();
    const previous = newestByModel[key];
    if (!previous || Number(record.savedAt || 0) >= Number(previous.savedAt || 0)) newestByModel[key] = record;
  });
  const records = Object.keys(newestByModel).map(key => newestByModel[key]);
  return json_({ ok: true, records: records });
}

function clearQuoteQueue_(gender, category) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = getOrCreateSheet_(ss, QUOTE_QUEUE_SHEET);
  syncHeaders_(sheet, QUOTE_QUEUE_HEADERS);
  if (sheet.getLastRow() < 2) return json_({ ok: true, cleared: 0 });
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, QUOTE_QUEUE_HEADERS.length).getValues();
  const kept = rows.filter(row => !(String(row[1] || '') === gender && String(row[2] || '') === category));
  const cleared = rows.length - kept.length;
  sheet.getRange(2, 1, rows.length, QUOTE_QUEUE_HEADERS.length).clearContent();
  if (kept.length) sheet.getRange(2, 1, kept.length, QUOTE_QUEUE_HEADERS.length).setValues(kept);
  sheet.hideSheet();
  return json_({ ok: true, cleared: cleared });
}

function deleteQuoteQueueModel_(model) {
  const target = String(model || '').trim();
  if (!target) return json_({ ok: false, error: '삭제할 모델명이 없습니다.' });
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = getOrCreateSheet_(ss, QUOTE_QUEUE_SHEET);
  syncHeaders_(sheet, QUOTE_QUEUE_HEADERS);
  if (sheet.getLastRow() < 2) return json_({ ok: true, deleted: 0 });
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, QUOTE_QUEUE_HEADERS.length).getValues();
  const kept = rows.filter(row => String(row[0] || '').trim() !== target);
  const deleted = rows.length - kept.length;
  sheet.getRange(2, 1, rows.length, QUOTE_QUEUE_HEADERS.length).clearContent();
  if (kept.length) sheet.getRange(2, 1, kept.length, QUOTE_QUEUE_HEADERS.length).setValues(kept);
  sheet.hideSheet();
  return json_({ ok: true, deleted: deleted });
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function getOrCreateSheet_(ss, name) {
  return ss.getSheetByName(name) || ss.insertSheet(name);
}

// Re-registration uses exact model/option identity and never creates product rows.
function reregistrationEligibility_(db, model, options) {
  const data = readReregistrationDb_(db, model);
  const items = data.items;
  const columns = data.columns;
  if (!items.length) return { duplicate: false, reregisterable: false, rowCount: 0, reason: '' };
  const emptyIds = row => ['SKU ID','바코드','발주가능상태','제품링크','노출상품ID','옵션ID'].every(name => !String(row[columns[name]] == null ? '' : row[columns[name]]).trim());
  // 쿠팡에서는 한 옵션의 판매중지 이후 같은 모델의 다른 옵션 제품링크도 함께
  // 사용할 수 없게 되는 경우가 있으므로, 모델 내 하나라도 판매중지면 전체
  // 모델 옵션을 재등록 대상으로 본다. 옵션 행 자체의 대응은 아래 모델SKU
  // 근거로 계속 개별 검증한다.
  // 2026-10-22: 판매중지·실적저조 옛 SKU는 제품DB가 아니라 판매중지SKU·실적저조SKU·그 외 재등록SKU 탭에 있다.
  // 그 탭에 같은 모델 줄이 있으면 재등록 대상이다(저장할 때 그 줄을 제품DB로 가져와 기존처럼 덮어쓴다).
  // 실적저조·그 외 재등록 줄은 링크가 살아 있고 같은 모델의 다른 옵션은 정상이라, 그 줄만으로는 모델 전체를 덮어쓰지 않는다
  // (제품DB에 살아 있는 옵션이 하나도 없을 때만 전체 재등록). 판매중지SKU 탭 줄은 링크가 죽은 것이라 모델 전체가 대상이다.
  // 2026-10-23: 재등록 목록 탭에서 제품DB로 옮겨 온 줄(현재상태 '재등록대상')도 재등록 대상이다.
  // 저장 중 탭 줄을 옮긴 직후의 두 번째 확인(options.pulledFromTab)과, 그 뒤 저장이 중간에 멈춰 제품DB에 남은 줄을 다시 저장할 때 통과시킨다.
  const pendingFromTab = items.length > 0 && items.every(item => String(item.values[columns['현재상태']] || '').trim() === '재등록대상');
  // 2026-10-23 사용자 요청: 사진선택에서 재등록SKU 탭 3개(판매중지SKU·실적저조SKU·그 외 재등록SKU)로 찾아 가져온 모델은
  // "판매중지 기본 옵션만 재등록할 수 있습니다" 검사에 걸리지 않고 무조건 재등록 가능하다.
  // 같은 모델의 일부 옵션이 제품DB에 정상으로 남아 있어도, 패키지 검사 때문에 막히지 않는다.
  const fromTab = items.some(item => item.tab);
  const stopped = fromTab
    || items.some(item => String(item.values[columns['현재상태']] || '').trim() === '판매중지')
    || items.some(item => isRejectedReregistrationState_(item.values[columns['현재상태']]))
    || pendingFromTab || Boolean(options && options.pulledFromTab);
  // 2026-10-23: 재등록 저장 때 옛 SKU ID 등을 비우지 않고 그대로 두므로(승인 때 덮어씀), 현재상태만으로 '다시 저장'을 판단한다.
  const retry = items.every(item => String(item.values[columns['현재상태']] || '').trim() === '재등록파일생성');
  void emptyIds;
  const keys = items.map(item => String(item.values[columns['모델SKU']] || '').trim().toUpperCase());
  const uniqueOptions = keys.every((key, index) => key && keys.indexOf(key) === index);
  // 패키지 검사: 재등록 탭에서 온 줄은 건너뛴다. 탭 줄을 제품DB로 옮긴 직후의 두 번째 확인(pulledFromTab)도 건너뛴다
  // (옮기기 전 첫 확인에서 제품DB에 원래 있던 줄은 이미 검사했다). 제품DB에 원래 있던 패키지 줄은 그대로 막는다.
  const skipPackageCheck = Boolean(options && options.pulledFromTab);
  const eligible = !data.casingMismatch && uniqueOptions && (stopped || retry)
    && items.every(item => skipPackageCheck || item.tab || !isReregistrationPackage_(item.values, columns));
  return { duplicate: true, reregisterable: eligible, rowCount: items.length,
    reason: eligible ? (retry ? '재등록 파일 다시 저장 가능'
        : items.some(item => isRejectedReregistrationState_(item.values[columns['현재상태']])) ? '반려 옵션 재등록 가능 (' + keys.join(', ') + ')'
        : '모델 내 판매중지 옵션이 있어 전체 옵션 재등록 가능')
      : data.casingMismatch ? '기존 모델명과 대소문자까지 정확히 같아야 재등록할 수 있습니다.'
      : !uniqueOptions ? '기존 모델SKU가 비어 있거나 중복되어 있습니다. 정확한 옵션 행을 먼저 확인해주세요.'
      : '판매중지 기본 옵션만 재등록할 수 있습니다(반려 옵션 포함). 기존 상태와 패키지 행을 확인해주세요.' };
}

function reregistrationColorToken_(value) {
  const text = String(value == null ? '' : value).trim().replace(/\s+/g, ' ').toUpperCase();
  if (!text) return '';
  const aliases = { '실버':'SI', 'SILVER':'SI', 'SI':'SI', '골드':'GO', 'GOLD':'GO', 'GO':'GO', '옐로골드':'GO', '옐로 골드':'GO', 'YELLOWGOLD':'GO', 'YELLOW GOLD':'GO', // 2026-12-08 사용자: 옐로골드도 골드
    
    '로즈골드':'RG', '로즈 골드':'RG', 'ROSE GOLD':'RG', 'ROSEGOLD':'RG', 'RG':'RG',
    '블랙':'BK', 'BLACK':'BK', 'BK':'BK', '화이트':'WH', 'WHITE':'WH', 'WH':'WH',
    // 2026-10-23 사용자 지침: 색상 이름 ↔ 코드 (사이트 새 SKU 코드와 같음)
    '레드':'RD', 'RED':'RD', 'RD':'RD', '핑크':'PK', 'PINK':'PK', 'PK':'PK', '블루':'BL', 'BLUE':'BL', 'BL':'BL',
    '그린':'GR', 'GREEN':'GR', 'GR':'GR', '퍼플':'PP', 'PURPLE':'PP', 'PP':'PP', '브라운':'BR', 'BROWN':'BR', 'BR':'BR',
    '베이지':'BE', 'BEIGE':'BE', 'BE':'BE', '네이비':'NV', 'NAVY':'NV', 'NV':'NV', '그레이':'GY', 'GRAY':'GY', 'GREY':'GY', 'GY':'GY',
    // 2026-12-15 사용자 확정: 옐로우 = YE (옐로골드는 위에서 골드)
    '옐로우':'YE', '옐로':'YE', 'YELLOW':'YE', 'YE':'YE' };
  // S and SS are not general color aliases. They are checked only in a model SKU below.
  return aliases[text] || 'TEXT:' + text;
}

function reregistrationSizeToken_(value, category) {
  const text = String(value == null ? '' : value).trim().replace(/\s+/g, ' ').toUpperCase();
  if (!text) return '';
  if (/^(FREE|FREE SIZE|프리|프리사이즈|프리 사이즈|ONE SIZE|ONESIZE)$/.test(text)) return 'FREE';
  if (String(category || '').trim() === '반지' && /^\d+(?:\.\d+)?\s*호?$/.test(text)) return 'RING:' + Number(text.replace(/\s*호$/, ''));
  const length = text.match(/^(\d+(?:\.\d+)?)\s*(CM|MM)$/);
  if (length) return 'LENGTH:' + Number(length[1]) + length[2];
  return 'TEXT:' + text;
}

function reregistrationOptionEvidence_(model, values, columns) {
  const text = name => String(values[columns[name]] == null ? '' : values[columns[name]]).trim();
  const sku = text('모델SKU');
  const key = sku.toUpperCase();
  const modelKey = String(model).trim().toUpperCase();
  const category = text('카테고리');
  let rawColor = text('색상');
  const rawSize = text('주얼리사이즈');
  const originalColor = rawColor;
  let conflict = '';
  const pipe = rawColor.indexOf('|');
  if (pipe >= 0) {
    if (rawColor.slice(0, pipe).trim().toUpperCase() !== key || rawColor.slice(pipe + 1).includes('|')) conflict = '색상 칸의 SKU 접두가 해당 행의 모델SKU와 다릅니다.';
    else rawColor = rawColor.slice(pipe + 1).trim();
  } else if (rawColor.toUpperCase() === key) rawColor = '';
  else if (key && rawColor.toUpperCase().endsWith(key)) {
    const start = rawColor.length - key.length;
    if (start > 0 && /\s/.test(rawColor.charAt(start - 1))) rawColor = rawColor.slice(0, start).trim();
  }
  const color = reregistrationColorToken_(rawColor);
  const size = reregistrationSizeToken_(rawSize, category);
  const title = text('상품명');
  // Only a complete trailing option segment can supply a title hint, never material/body text.
  const segments = title.split(/[,，|]/).map(part => part.trim());
  const parenthesized = title.match(/\(([^()]*)\)\s*$/);
  const segment = segments.length > 1 ? segments[segments.length - 1] : parenthesized ? parenthesized[1].trim() : '';
  const colorWords = '(실버|SILVER|골드|GOLD|로즈\\s*골드|ROSE\\s*GOLD|블랙|BLACK|화이트|WHITE)';
  const sizeWords = '(FREE(?:\\s*SIZE)?|프리(?:\\s*사이즈)?|S|M|L|XL|XXL|\\d+(?:\\.\\d+)?\\s*호)';
  const colorFirst = segment.toUpperCase().match(new RegExp('^' + colorWords + '(?:\\s*' + sizeWords + ')?$'));
  const sizeFirst = segment.toUpperCase().match(new RegExp('^' + sizeWords + '\\s*' + colorWords + '$'));
  let titleColor = colorFirst ? reregistrationColorToken_(colorFirst[1]) : sizeFirst ? reregistrationColorToken_(sizeFirst[2]) : '';
  let titleSize = colorFirst ? reregistrationSizeToken_(colorFirst[2] || '', category) : sizeFirst ? reregistrationSizeToken_(sizeFirst[1], category) : '';
  let optionStart = segments.length - 1;
  if (!titleColor && segments.length >= 3 && /^(?:\d+(?:\.\d+)?\s*(?:CM|MM|호)|S|M|L|XL|XXL|FREE|프리)$/i.test(segment)) {
    const preceding = reregistrationColorToken_(segments[segments.length - 2]);
    if (preceding && !preceding.startsWith('TEXT:')) {
      titleColor = preceding;
      titleSize = reregistrationSizeToken_(segment, category);
      optionStart--;
    }
  }
  if (titleColor && optionStart > 1) {
    const priorColor = reregistrationColorToken_(segments[optionStart - 1]);
    if (priorColor && !priorColor.startsWith('TEXT:')) conflict = '상품명 끝에 여러 색상 옵션이 함께 적혀 있습니다.';
  }
  if (color && titleColor && color !== titleColor) conflict = '색상 칸과 상품명 끝의 색상이 서로 다릅니다.';
  if (size && titleSize && size !== titleSize) conflict = '사이즈 칸과 상품명 끝의 사이즈가 서로 다릅니다.';
  let tail = null;
  if (key.indexOf(modelKey) === 0) {
    const boundary = key.slice(modelKey.length);
    const candidate = boundary.charAt(0) === '-' ? boundary.slice(1) : boundary;
    if (candidate && candidate.charAt(0) !== '-') tail = candidate;
  }
  // 2026-10-23 사용자 지침: 색상 칸·상품명에 색상이 없으면 모델SKU 끝 코드로 색상을 읽는다
  // (BK 블랙, WH 화이트, RG 로즈골드, GO 골드, SI 실버, 옛 표기 S·SS 실버, SG 골드 등). 코드 뒤에 숫자가 붙은 사이즈 코드는 읽지 않는다.
  let tailColor = '';
  if (tail) {
    const code = tail.toUpperCase();
    const legacyCodes = { S: 'SI', SS: 'SI', SG: 'GO' };
    const token = legacyCodes[code] || reregistrationColorToken_(code);
    if (token && !token.startsWith('TEXT:')) tailColor = token;
  }
  return { sku: sku, key: key, rawColor: originalColor, rawSize: rawSize, category: category,
    color: color, size: size, titleColor: titleColor, titleSize: titleSize, tail: tail, tailColor: tailColor, conflict: conflict };
}

function reregistrationSemanticOption_(source, old, hasOtherSizes, fillBlankSize) {
  if (source.conflict || old.conflict || source.tail === null) return false;
  if (source.color && old.color && source.color !== old.color) return false;
  if (source.size && old.size && source.size !== old.size) return false;
  if (source.color && old.titleColor && source.color !== old.titleColor) return false;
  if (source.size && old.titleSize && source.size !== old.titleSize) return false;
  // Two explicit metadata fields outrank opaque historical SKU codes (e.g. US 5 -> KR 9호).
  if (source.color && source.size && old.color === source.color && old.size === source.size) return true;
  // 2026-10-23: 색상이 같고 사이즈도 같으면(둘 다 비었거나 FREE도 같은 것으로 봄) 같은 옵션이다.
  // 옛 모델SKU 끝 코드(B·W·R·S·SG 등)는 제각각이라 코드로는 못 맞추므로 색상 칸(없으면 상품명 끝 색상)으로 맞춘다.
  // 같은 색상·사이즈 기존 줄이 둘 이상이면 아래 호출부에서 그대로 멈춘다.
  const plainSize = value => value && value !== 'FREE' ? value : '';
  const oldColorAny = old.color || old.titleColor || old.tailColor;
  if (source.color && oldColorAny === source.color && plainSize(source.size) === plainSize(old.size || old.titleSize)) return true;
  // 2026-12-08: 기존 행의 사이즈 근거가 전혀 없고(칸·상품명·SKU 끝 모두 공란) 새 옵션에만 사이즈가 있어도,
  // 같은 색상이 새 옵션 중 한 개뿐이면 같은 옵션으로 본다(we011425: 기존 rose gold 사이즈 공란 vs 새 RG1621 16~21cm).
  // 사이즈는 저장할 때 새 값으로 채워진다. 기존 같은 색상 행이 둘 이상이면 호출부가 그대로 멈춘다.
  if (fillBlankSize && source.color && oldColorAny === source.color && plainSize(source.size)
    && !plainSize(old.size) && !plainSize(old.titleSize) && !(old.tail && /\d/.test(old.tail))) return true;
  if (source.color !== 'SI' || !source.size || old.tail === null || !source.tail.startsWith('SI')) return false;
  if (old.color && old.color !== 'SI') return false;
  const sourceSizeCode = source.tail.slice(2);
  const explicitSize = old.size || old.titleSize;
  const aliases = ['SI', 'SS', 'S'];
  const parses = aliases.filter(alias => old.tail.indexOf(alias) === 0).map(alias => ({ alias: alias, sizeCode: old.tail.slice(alias.length) }));
  if (source.size === 'FREE') {
    // A missing legacy size is supported only for a known color-only spelling with no size evidence.
    return sourceSizeCode === '' && parses.some(item => item.sizeCode === '')
      && (!explicitSize || explicitSize === 'FREE') && !hasOtherSizes
      && (old.color === 'SI' || old.titleColor === 'SI');
  }
  const sourceLiteralSize = source.size.startsWith('TEXT:') ? source.size.slice(5).replace(/\s/g, '') : '';
  const letterSize = /^(S|M|L|XL|XXL)$/.test(sourceLiteralSize);
  const expectedSizeCode = sourceSizeCode || (letterSize ? sourceLiteralSize : '');
  if (!expectedSizeCode || (explicitSize && explicitSize !== source.size)) return false;
  // Numeric codes lose units/decimals and may use foreign sizing. Never infer a size from digits alone.
  if (!explicitSize && !letterSize) return false;
  // A complete trailing title option can confirm a legacy color-only code with an explicit length/size.
  if (old.titleColor === 'SI' && old.titleSize === source.size && parses.some(item => item.sizeCode === '')) return true;
  const matching = parses.filter(item => item.sizeCode === expectedSizeCode);
  if (matching.length !== 1) return false;
  // SS could mean silver SS with no size, or silver S + size S. Metadata must settle that case.
  if (!explicitSize && parses.some(item => item.sizeCode === '')) return false;
  // A matching size alone cannot distinguish silver SS/S from stainless/small codes.
  return Boolean(old.color === 'SI' || old.titleColor === 'SI');
}

function reregistrationOptionMatches_(model, existing, columns, newRows, sourceColumns) {
  const oldEvidence = existing.map(item => reregistrationOptionEvidence_(model, item.values, columns));
  const sourceEvidence = newRows.map(source => reregistrationOptionEvidence_(model, source, sourceColumns));
  const byKey = {};
  oldEvidence.forEach((item, index) => { (byKey[item.key] || (byKey[item.key] = [])).push(index); });
  const matches = new Array(newRows.length).fill(null);
  const reserved = {};
  const modelKey = String(model).trim().toUpperCase();
  const describe = item => item.sku + ' [색상: ' + (item.rawColor || '공란') + ', 사이즈: ' + (item.rawSize || '공란') + ']';
  const fail = (index, reason, candidates) => {
    const indices = candidates || existing.map((_, i) => i);
    const details = indices.slice(0, 8).map(i => existing[i].sheetRow + '행 ' + describe(oldEvidence[i])).join('; ');
    throw new Error(model + ': ' + reason + ' 새 옵션 ' + describe(sourceEvidence[index]) + ' / 기존 ' + details
      + (indices.length > 8 ? '; 외 ' + (indices.length - 8) + '행' : '') + '. 기존 색상·사이즈 또는 새 입력을 확인해주세요. 기존 행은 변경하지 않았습니다.');
  };
  const reserve = (sourceIndex, oldIndex, method) => {
    if (reserved[oldIndex] !== undefined) fail(sourceIndex, '같은 기존 행에 두 옵션이 중복 매칭됐습니다.', [oldIndex]);
    reserved[oldIndex] = sourceIndex;
    matches[sourceIndex] = { old: existing[oldIndex], rename: sourceEvidence[sourceIndex].key !== oldEvidence[oldIndex].key, method: method };
  };
  // Pass 1: reserve all exact identities before any separator or semantic fallback.
  sourceEvidence.forEach((item, index) => {
    if (String(newRows[index][sourceColumns['모델명/품번']] || '').trim() !== model || isReregistrationPackage_(newRows[index], sourceColumns)) throw new Error(model + ': 다른 모델 또는 패키지 옵션은 재등록할 수 없습니다.');
    if (!item.key) throw new Error(model + ': 새 모델SKU가 비어 있습니다. 기존 행은 변경하지 않았습니다.');
    const exact = byKey[item.key] || [];
    if (exact.length === 1) reserve(index, exact[0], 'exact');
  });
  // Pass 2: preserve the existing single-boundary-hyphen rule, also before semantic matching.
  sourceEvidence.forEach((item, index) => {
    if (matches[index] || item.tail === null) return;
    const separated = item.key.slice(modelKey.length).charAt(0) === '-';
    const alternate = byKey[modelKey + (separated ? '' : '-') + item.tail] || [];
    if (alternate.length === 1) reserve(index, alternate[0], 'separator');
  });
  // Pass 3: 옛 색상코드 표기(S/SS→SI, SG→GO). 같은 옵션 후보가 정확히 1행이고 색상·사이즈 근거가 어긋나지 않을 때만.
  sourceEvidence.forEach((item, index) => {
    if (matches[index] || item.conflict) return;
    const key = legacySkuKey_(item.key, model);
    const candidates = oldEvidence.map((old, i) => legacySkuKey_(old.key, model) === key ? i : -1).filter(i => i >= 0);
    if (candidates.length !== 1 || reserved[candidates[0]] !== undefined) return;
    const old = oldEvidence[candidates[0]];
    if (old.conflict) return;
    if (item.color && old.color && item.color !== old.color) return;
    if (item.color && old.titleColor && item.color !== old.titleColor) return;
    const sizeOf = value => value && value !== 'FREE' ? value : '';
    if (sizeOf(item.size) || sizeOf(old.size) || sizeOf(old.titleSize)) return;
    reserve(index, candidates[0], 'legacy-code');
  });
  const hasOtherSizes = sourceEvidence.concat(oldEvidence).some(item => (item.size && item.size !== 'FREE') || (item.titleSize && item.titleSize !== 'FREE'));
  sourceEvidence.forEach((item, index) => {
    if (matches[index]) return;
    // Check all same-model rows first. Removing reserved rows must not conceal ambiguity.
    const fillBlankSize = Boolean(item.color) && sourceEvidence.filter(other => other.color === item.color).length === 1;
    const candidates = oldEvidence.map((old, i) => reregistrationSemanticOption_(item, old, hasOtherSizes, fillBlankSize) ? i : -1).filter(i => i >= 0);
    if (candidates.length > 1) fail(index, '색상·사이즈가 같은 기존 옵션이 여러 행에 있어 자동 연결할 수 없습니다.', candidates);
    if (candidates.length === 1) { reserve(index, candidates[0], 'semantic'); return; }
    if (existing.length === 1 && newRows.length === 1) {
      const old = oldEvidence[0];
      const knownTail = old.tail && /^(SI|SS|S|GO|RG|BK|WH)(?:S|M|L|XL|XXL|\d+)?$/.test(old.tail);
      if (!item.conflict && !old.conflict && !old.color && !old.size && !old.titleColor && !old.titleSize && !knownTail) {
        reserve(index, 0, 'single-unknown'); return;
      }
      // 옵션이 하나뿐인 색상 단일 상품: 예전 모델SKU는 색상을 옛 코드(실버 S/SS, 골드 SG)로 붙이고
      // 색상·사이즈 칸을 비워 둔 경우가 많다. 새 입력에 사이즈가 없고 기존 행에도 다른 색상·사이즈 근거가 없으면 같은 옵션으로 본다.
      const legacyColorTails = { SI: ['SI', 'SS', 'S'], GO: ['GO', 'SG'] };
      const legacyTails = legacyColorTails[item.color] || [];
      const noSize = value => !value || value === 'FREE';
      if (!item.conflict && !old.conflict && item.tail === item.color && legacyTails.indexOf(old.tail) >= 0
        && noSize(item.size) && noSize(old.size) && noSize(old.titleSize)
        && (!old.color || old.color === item.color) && (!old.titleColor || old.titleColor === item.color)) {
        reserve(index, 0, 'single-legacy-color'); return;
      }
    }
    fail(index, item.conflict || oldEvidence.find(old => old.conflict)?.conflict || '모델SKU가 정확히 한 행에 대응하지 않습니다. 색상·사이즈 근거가 부족하거나 서로 다릅니다.');
  });
  return matches;
}

function planReregistration_(db, model, newRows, options) {
  const eligibility = reregistrationEligibility_(db, model, options);
  if (!eligibility.reregisterable) throw new Error(model + ': ' + (eligibility.reason || '재등록할 기존 행이 없습니다.'));
  assertUniqueProductKeys_(newRows, '재등록 옵션');
  const data = readReregistrationDb_(db, model);
  const existing = data.items;
  const columns = data.columns;
  if (!Array.isArray(newRows) || !newRows.length || newRows.length !== existing.length) throw new Error(model + ': 기존 옵션 수와 새 옵션 수가 다릅니다. 기존 행은 변경하지 않았습니다.');
  const sourceColumns = {};
  PRODUCT_DB_HEADERS.forEach((name, index) => { sourceColumns[name] = index; });
  // Incoming arrays use the app schema; target coordinates use actual Sheet headers.
  const editable = ['거래처','성별','카테고리','창고번호','이미지','상품명','색상','주얼리사이즈','치수',
    '원가(부가세포함)','쿠팡 판매가','공급가','마진','제조국명'];
  const maxOrder = Math.max(0, ...db.getRange(2, columns['기본순서'] + 1, db.getLastRow() - 1, 1).getValues().map(row => Number(row[0]) || 0));
  if (!Number.isSafeInteger(maxOrder + 1)) throw new Error('제품DB 기본순서 값이 안전한 숫자 범위를 벗어났습니다. 기존 행은 변경하지 않았습니다.');
  const targets = {};
  // Resolve all option identities before planning any edits. Production passes its existing 34-column sourceColumns.
  const optionMatches = reregistrationOptionMatches_(model, existing, columns, newRows, sourceColumns);
  const allKeys = db.getRange(2, columns['모델SKU'] + 1, db.getLastRow() - 1, 1).getDisplayValues();
  const items = newRows.map((source, index) => {
    if (String(source[dbColumn_('모델명/품번')] || '').trim() !== model || isPackageProductDbRow_(source)) throw new Error(model + ': 다른 모델 또는 패키지 옵션은 재등록할 수 없습니다.');
    const sourceKey = String(source[dbColumn_('모델SKU')] || '').trim().toUpperCase();
    if (!sourceKey) throw new Error(model + ': 새 모델SKU가 비어 있습니다. 기존 행은 변경하지 않았습니다.');
    const old = optionMatches[index].old;
    if (allKeys.some((entry, index) => index + 2 !== old.sheetRow && String(entry[0] || '').trim().toUpperCase() === sourceKey)) {
      throw new Error(model + ': 새 모델SKU가 다른 기존 행과 중복됩니다. 기존 행은 변경하지 않았습니다.');
    }
    if (targets[old.sheetRow]) throw new Error(model + ': 같은 기존 행에 두 옵션이 중복 매칭됐습니다. 기존 행은 변경하지 않았습니다.');
    targets[old.sheetRow] = true;
    const changes = [];
    const change = (name, after) => {
      const column = columns[name];
      if (column === undefined) return;
      const before = old.formulas[column] || old.values[column];
      if (String(before == null ? '' : before) !== String(after)) changes.push({ column: column + 1, before: before, after: after });
    };
    editable.forEach(name => {
      const value = source[dbColumn_(name)];
      if (value !== undefined && value !== null && String(value).trim() !== '') change(name, value);
    });
    if (optionMatches[index].rename) change('모델SKU', source[dbColumn_('모델SKU')]);
    // 2026-10-23 사용자 요청: SKU ID·바코드·발주가능상태·제품링크·노출상품ID·옵션ID는 비우지 않는다.
    // 승인 전까지 옛 정보가 필요할 때가 있어 그대로 두고, 쿠팡 승인 연결 때 새 값으로 덮어쓴다.
    change('현재상태', '재등록파일생성');
    change('기본순서', maxOrder + 1);
    return { sheetRow: old.sheetRow, values: old.values, formulas: old.formulas, changes: changes };
  });
  return { items: items, headers: data.headers, columns: columns,
    retry: existing.every(item => String(item.values[columns['현재상태']]).trim() === '재등록파일생성') };
}

function registrationCellData_(value) {
  if (value === '' || value == null) return {};
  if (typeof value === 'number') return { userEnteredValue: { numberValue: value } };
  if (typeof value === 'boolean') return { userEnteredValue: { boolValue: value } };
  return { userEnteredValue: String(value).startsWith('=') ? { formulaValue: String(value) } : { stringValue: String(value) } };
}

function reregisterModel_(ss, db, model, newRows, operationId) {
  let plan = planReregistration_(db, model, newRows);
  // Confirm the Sheets service and permission before creating any backup.
  Sheets.Spreadsheets.get(ss.getId(), { fields: 'spreadsheetId' });
  backupProductDbSheet_(ss, db, '동일모델재등록');
  // 판매중지SKU·실적저조SKU·그 외 재등록SKU 탭에 있던 옛 줄은 백업 뒤 제품DB 맨 아래로 옮긴 다음 기존 방식대로 덮어쓴다.
  const trace = {};
  // 2026-11-04: 중복 옛 줄은 최근 줄을 제품DB로 옮기기 '전에' 비관리SKU로 먼저 치운다.
  // 나중에 치우면 탭에 혼자 남은 옛 줄이 중복으로 보이지 않아 두 번째 확인에서 같은 모델SKU 2줄로 막힌다(we011316).
  const duplicateSkuIds = plan.items.some(item => item.sheetRow < 0) ? collectDuplicateTabSkuIds_(ss, db, model) : [];
  const duplicatesMoved = moveDuplicateTabRowsToUnmanaged_(ss, model, duplicateSkuIds);
  const pulled = plan.items.some(item => item.sheetRow < 0) ? moveReregistrationTabRowsToDb_(ss, db, model, trace) : 0;
  let rechecked;
  try {
    rechecked = planReregistration_(db, model, newRows, { pulledFromTab: pulled > 0 });
  } catch (error) {
    throw new Error(String(error.message || error) + restoreReregistrationTabRows_(ss, db, pulled > 0 ? trace : null));
  }
  if (pulled) {
    if (rechecked.items.some(item => item.sheetRow < 0) || rechecked.items.length !== plan.items.length) throw new Error('탭에서 옮긴 옛 줄을 제품DB에서 다시 찾지 못했습니다. 백업과 제품DB를 확인해주세요.' + restoreReregistrationTabRows_(ss, db, trace));
    plan = rechecked;
  } else if (JSON.stringify(plan) !== JSON.stringify(rechecked)) throw new Error('제품DB가 확인 중 변경되었습니다. 다시 저장해주세요.');
  const requests = [];
  const sheetId = db.getSheetId();
  plan.items.forEach(item => item.changes.forEach(change => requests.push({ updateCells: {
    range: { sheetId: sheetId, startRowIndex: item.sheetRow - 1, endRowIndex: item.sheetRow,
      startColumnIndex: change.column - 1, endColumnIndex: change.column },
    rows: [{ values: [registrationCellData_(change.after)] }], fields: 'userEnteredValue'
  } })));
  // Move the entire row, including custom columns, formulas, formatting and row height.
  const rowOrder = Array.from({ length: db.getLastRow() }, (_, index) => index + 1);
  plan.items.forEach((item, index) => {
    const sourceIndex = rowOrder.indexOf(item.sheetRow);
    const targetIndex = index + 1;
    if (sourceIndex === targetIndex) return;
    requests.push({ moveDimension: { source: { sheetId: sheetId, dimension: 'ROWS', startIndex: sourceIndex, endIndex: sourceIndex + 1 }, destinationIndex: targetIndex } });
    rowOrder.splice(sourceIndex, 1);
    rowOrder.splice(targetIndex, 0, item.sheetRow);
  });
  // 2026-11-04 사용자 요청: 같은 모델의 나머지 옵션(재등록 대상이 아닌 정상 줄)도 재등록 줄 바로 아래로 모아 정렬한다.
  // 값은 바꾸지 않고 줄 위치만 옮긴다(기존 순서 유지).
  const targetRows = {};
  plan.items.forEach(item => { targetRows[item.sheetRow] = true; });
  const modelValues = db.getRange(1, plan.columns['모델명/품번'] + 1, db.getLastRow(), 1).getValues();
  const wantedModel = String(model).trim().toLowerCase();
  const siblings = [];
  modelValues.forEach((value, index) => {
    const sheetRow = index + 1;
    if (sheetRow > 1 && !targetRows[sheetRow] && String(value[0] || '').trim().toLowerCase() === wantedModel) siblings.push(sheetRow);
  });
  siblings.forEach((sheetRow, index) => {
    const sourceIndex = rowOrder.indexOf(sheetRow);
    const targetIndex = plan.items.length + index + 1;
    if (sourceIndex === targetIndex) return;
    requests.push({ moveDimension: { source: { sheetId: sheetId, dimension: 'ROWS', startIndex: sourceIndex, endIndex: sourceIndex + 1 }, destinationIndex: targetIndex } });
    rowOrder.splice(sourceIndex, 1);
    rowOrder.splice(targetIndex, 0, sheetRow);
  });
  if (!plan.retry) {
    const history = getOrCreateSheet_(ss, SKU_REPLACEMENT_SHEET);
    if (history.getLastRow() === 0) {
      ensureSheetSize_(history, 1, SKU_REPLACEMENT_HEADERS.length);
      history.getRange(1, 1, 1, SKU_REPLACEMENT_HEADERS.length).setValues([SKU_REPLACEMENT_HEADERS]);
    } else {
      const currentHistoryHeaders = history.getRange(1, 1, 1, SKU_REPLACEMENT_HEADERS.length).getDisplayValues()[0];
      if (!SKU_REPLACEMENT_HEADERS.every((name, index) => currentHistoryHeaders[index] === name)) {
        throw new Error('SKU 교체이력 열 순서가 예상과 다릅니다. 기존 데이터는 변경하지 않았습니다.');
      }
    }
    const recordedAt = new Date().toISOString();
    const historyRows = plan.items.map(item => [recordedAt, model, model, String(item.values[plan.columns['SKU ID']] || ''),
      String(item.values[plan.columns['바코드']] || ''), item.values[plan.columns['창고번호']] || '', '동일모델재등록', operationId,
      JSON.stringify({ headers: plan.headers, values: item.values.map((value, i) => item.formulas[i] || value) }), '']);
    requests.push({ appendCells: { sheetId: history.getSheetId(), rows: historyRows.map(row => ({ values: row.map(registrationCellData_) })), fields: 'userEnteredValue' } });
  }
  SpreadsheetApp.flush();
  // All edits, row moves and retired-SKU history are committed together or rejected together.
  try {
    Sheets.Spreadsheets.batchUpdate({ requests: requests }, ss.getId());
  } catch (error) {
    throw new Error('재등록 일괄 반영 실패: ' + String(error.message || error).slice(0, 300) + restoreReregistrationTabRows_(ss, db, pulled > 0 ? trace : null));
  }
  SpreadsheetApp.flush();
  const afterRange = db.getRange(2, 1, plan.items.length, plan.headers.length);
  const after = afterRange.getValues();
  const formulas = afterRange.getFormulas();
  after.forEach((row, index) => {
    const source = newRows[index];
    const item = plan.items[index];
    if (String(row[plan.columns['모델SKU']]).trim().toUpperCase() !== String(source[dbColumn_('모델SKU')]).trim().toUpperCase()
      || row[plan.columns['현재상태']] !== '재등록파일생성'
      ) {
      throw new Error('재등록 반영 결과 확인에 실패했습니다. 백업과 제품DB를 확인해주세요.');
    }
    const changed = {};
    item.changes.forEach(change => {
      const column = change.column - 1;
      changed[column] = true;
      const actual = typeof change.after === 'string' && change.after.startsWith('=') ? formulas[index][column] : row[column];
      if (String(actual == null ? '' : actual) !== String(change.after)) throw new Error('재등록 입력값 확인 실패: ' + plan.headers[column]);
    });
    item.values.forEach((before, column) => {
      // Sheets adjusts native formula references when rows move.
      if (changed[column] || item.formulas[column]) return;
      if (String(row[column] == null ? '' : row[column]) !== String(before == null ? '' : before)) {
        throw new Error('재등록 보존값 확인 실패: ' + (plan.headers[column] || ('열 ' + (column + 1))));
      }
    });
  });
  return { updatedRows: plan.items.length, status: '재등록파일생성', duplicatesMoved: duplicatesMoved };
}

// Read the current header layout without migrating or rewriting the product DB.
function readReregistrationDb_(db, model) {
  const width = db.getLastColumn();
  if (db.getLastRow() < 2) return { headers: [], columns: {}, width: width, items: [], casingMismatch: false };
  const headers = db.getRange(1, 1, 1, width).getDisplayValues()[0].map(value => String(value || '').trim());
  const columns = {};
  headers.forEach((header, index) => {
    if (!header) return;
    if (columns[header] !== undefined) throw new Error('제품DB에 같은 이름의 열이 중복됩니다: ' + header);
    columns[header] = index;
  });
  // These display labels are established product DB aliases. Keep the Sheet's
  // original headers and resolve only the application field-to-column mapping.
  const aliases = {
    '원가(부가세포함)': ['원가'],
    '쿠팡 판매가': ['판매가'],
    '현재상태': ['SKU매칭상태']
  };
  Object.keys(aliases).forEach(canonical => {
    const present = [canonical].concat(aliases[canonical]).filter(name => columns[name] !== undefined);
    if (present.length > 1) throw new Error('제품DB에 같은 의미의 열이 중복됩니다: ' + present.join(', '));
    if (present.length === 1) columns[canonical] = columns[present[0]];
  });
  ['현재상태','모델명/품번','모델SKU','SKU ID','바코드','발주가능상태','제품링크','노출상품ID','옵션ID','기본순서'].forEach(name => {
    if (columns[name] === undefined) throw new Error('제품DB 열을 찾을 수 없습니다: ' + name);
  });
  const wanted = String(model || '').trim();
  const range = db.getRange(2, 1, db.getLastRow() - 1, width);
  const values = range.getValues();
  const formulas = range.getFormulas();
  const items = values.map((row, index) => ({ sheetRow: index + 2, values: row, formulas: formulas[index] }))
    .filter(item => wanted && String(item.values[columns['모델명/품번']] || '').trim().toLowerCase() === wanted.toLowerCase());
  readReregistrationTabRows_(db.getParent(), wanted, headers).forEach((row, index) => {
    items.push({ sheetRow: -(index + 1), values: row.values, formulas: row.formulas, tab: row.tab });
  });
  return { headers: headers, columns: columns, width: width, items: scopeReregistrationItems_(items, columns),
    casingMismatch: items.some(item => String(item.values[columns['모델명/품번']] || '').trim() !== wanted) };
}

/**
 * 2026-10-23: 재등록 대상 줄의 범위.
 * - 판매중지(판매중지SKU 탭 줄이나 현재상태 '판매중지'가 있는 모델): 링크가 죽어 같은 모델 전 옵션이 대상이다.
 * - 그 외(실적저조SKU·그 외 재등록SKU 탭): 링크가 살아 있고 다른 옵션은 정상 입고 중이므로 그 탭 줄만 대상이다.
 *   탭 줄을 제품DB로 옮긴 뒤에도 현재상태 '재등록대상'·'재등록파일생성'으로 구별해 같은 줄만 대상으로 본다.
 *   제품DB에 정상으로 있는 같은 모델의 다른 옵션(예: 골드)은 건드리지 않는다.
 * 대상으로 볼 줄이 하나도 없으면 줄을 줄이지 않는다(기존 판단 그대로).
 */
function scopeReregistrationItems_(items, columns) {
  const state = item => String(item.values[columns['현재상태']] || '').trim();
  const wholeModel = items.some(item => (item.tab && item.tab.name === '판매중지SKU') || state(item) === '판매중지');
  if (wholeModel) return items;
  const targets = items.filter(item => item.tab || isRejectedReregistrationState_(state(item)) || state(item) === '재등록대상' || state(item) === '재등록파일생성');
  return targets.length ? targets : items;
}

/** 2026-12-28 사용자 요청: 쿠팡에서 반려된 줄('반려', 처리 결정 '재등록시도')도 다시 등록할 수 있다. 단종·비관리·등록불가가 같이 적힌 줄은 제외. */
function isRejectedReregistrationState_(value) {
  const text = String(value == null ? '' : value).replace(/\s+/g, '');
  return /반려|재등록시도/.test(text) && !/단종|비관리|등록불가/.test(text);
}

// 2026-10-22: 제품DB에서 빠진 옛 SKU 탭. 같은 모델 줄은 재등록할 때 제품DB로 다시 가져온다.
const REREGISTRATION_SOURCE_TABS_ = ['판매중지SKU', '실적저조SKU', '그 외 재등록SKU', '재등록SKU'];

/** 옛 SKU 탭에서 모델명이 같은 줄을 제품DB 열 순서로 맞춰 읽는다(시트는 바꾸지 않음). */
function readReregistrationTabRows_(ss, model, dbHeaders) {
  const wanted = String(model || '').trim().toLowerCase();
  const found = [];
  if (!wanted || !ss) return found;
  REREGISTRATION_SOURCE_TABS_.forEach(name => {
    const sheet = ss.getSheetByName(name);
    if (!sheet || sheet.getLastRow() < 2) return;
    const width = sheet.getLastColumn();
    const headers = sheet.getRange(1, 1, 1, width).getDisplayValues()[0].map(value => String(value || '').trim());
    const modelCol = headers.indexOf('모델명/품번');
    if (modelCol < 0) return;
    const range = sheet.getRange(2, 1, sheet.getLastRow() - 1, width);
    const values = range.getValues();
    const formulas = range.getFormulas();
    values.forEach((row, index) => {
      if (String(row[modelCol] || '').trim().toLowerCase() !== wanted) return;
      const at = dbHeaders.map(header => headers.indexOf(header));
      found.push({ tab: { name: name, row: index + 2 },
        values: at.map(column => column < 0 ? '' : row[column]),
        formulas: at.map(column => column < 0 ? '' : formulas[index][column]) });
    });
  });
  // 2026-11-04: 재등록 탭에 같은 모델SKU 줄이 둘 이상이면(예전 재등록으로 생긴 중복 등록, 예: we011316BK 2줄)
  // SKU ID가 가장 큰(최근) 줄 하나만 재등록 대상으로 남기고, 나머지는 found.duplicates로 따로 돌려준다.
  // 중복 줄은 재등록 저장 맨 앞에서 비관리SKU 탭('비관리(중복등록)')으로 옮긴다(moveDuplicateTabRowsToUnmanaged_).
  const skuAt = dbHeaders.indexOf('모델SKU'), idAt = dbHeaders.indexOf('SKU ID');
  if (skuAt < 0 || idAt < 0) return found;
  const idNumber = row => Number(String(row.values[idAt] == null ? '' : row.values[idAt]).replace(/\D/g, '')) || 0;
  const best = {};
  found.forEach(row => {
    const key = String(row.values[skuAt] || '').trim().toUpperCase();
    if (!key) return;
    if (!best[key] || idNumber(row) > idNumber(best[key])) best[key] = row;
  });
  const keepers = [], duplicates = [];
  found.forEach(row => {
    const key = String(row.values[skuAt] || '').trim().toUpperCase();
    (!key || best[key] === row ? keepers : duplicates).push(row);
  });
  keepers.duplicates = duplicates;
  return keepers;
}

/** 재등록 전에 중복으로 가려진 탭 줄의 SKU ID 목록(저장이 끝난 뒤 비관리SKU로 옮길 대상). */
function collectDuplicateTabSkuIds_(ss, db, model) {
  const headers = db.getRange(1, 1, 1, db.getLastColumn()).getDisplayValues()[0].map(value => String(value || '').trim());
  const idAt = headers.indexOf('SKU ID');
  const rows = readReregistrationTabRows_(ss, model, headers);
  return idAt < 0 ? [] : (rows.duplicates || []).map(row => String(row.values[idAt] == null ? '' : row.values[idAt]).trim()).filter(Boolean);
}

/**
 * 2026-11-04 사용자 요청: 재등록할 때 같은 모델SKU의 오래된 옛 줄(중복 등록)은
 * 현재상태 '비관리(중복등록)'로 적어 비관리SKU 탭으로 옮기고 원래 탭에서 지운다.
 * - 줄 전체를 시트 복사(copyTo)로 옮긴다: 값·서식·계산식이 빠지지 않는다(계산식의 같은 줄 참조도 새 줄로 맞춰짐).
 * - 비관리SKU에 그 SKU ID가 이미 있으면 다시 붙이지 않고 원래 탭에서 지우기만 한다(여러 번 눌러도 한 줄).
 * - 복사가 확인된 뒤에만 원래 탭에서 지운다. 실패하면 조용히 넘어가지 않고 오류로 알린다.
 */
function moveDuplicateTabRowsToUnmanaged_(ss, model, skuIds) {
  if (!skuIds || !skuIds.length) return 0;
  const target = ss.getSheetByName('비관리SKU');
  if (!target) throw new Error('중복 옛 줄을 옮길 비관리SKU 탭이 없습니다. 아무것도 바꾸지 않았습니다.');
  const targetWidth = target.getLastColumn();
  const targetHeaders = target.getRange(1, 1, 1, targetWidth).getDisplayValues()[0].map(value => String(value || '').trim());
  const tCol = name => targetHeaders.indexOf(name);
  if (tCol('SKU ID') < 0 || tCol('현재상태') < 0) throw new Error('비관리SKU 탭에서 SKU ID·현재상태 열을 찾지 못했습니다. 아무것도 바꾸지 않았습니다.');
  const idText = value => String(value == null ? '' : value).trim();
  const existingIds = {};
  if (target.getLastRow() > 1) {
    target.getRange(2, tCol('SKU ID') + 1, target.getLastRow() - 1, 1).getDisplayValues()
      .forEach(row => { if (idText(row[0])) existingIds[idText(row[0])] = true; });
  }
  const wanted = String(model || '').trim().toLowerCase();
  const ids = {};
  skuIds.forEach(id => { ids[idText(id)] = true; });
  const removals = [];
  REREGISTRATION_SOURCE_TABS_.forEach(name => {
    const sheet = ss.getSheetByName(name);
    if (!sheet || sheet.getLastRow() < 2) return;
    const width = sheet.getLastColumn();
    const headers = sheet.getRange(1, 1, 1, width).getDisplayValues()[0].map(value => String(value || '').trim());
    const modelCol = headers.indexOf('모델명/품번'), idCol = headers.indexOf('SKU ID'), nameCol = headers.indexOf('상품명');
    if (modelCol < 0 || idCol < 0) return;
    // 원래 탭과 비관리SKU의 앞쪽 열이 같은 순서여야 줄 전체 복사를 쓸 수 있다.
    const sameLayout = headers.every((header, index) => !header || header === targetHeaders[index]);
    const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, width).getDisplayValues();
    values.forEach((row, index) => {
      const id = idText(row[idCol]);
      if (String(row[modelCol] || '').trim().toLowerCase() !== wanted || !ids[id]) return;
      const sourceRow = index + 2;
      if (!existingIds[id]) {
        if (!sameLayout) throw new Error(name + ' 탭과 비관리SKU 탭의 열 순서가 달라 중복 옛 줄(SKU ' + id + ')을 옮기지 못했습니다. 아무것도 바꾸지 않았습니다.');
        const at = target.getLastRow() + 1;
        ensureSheetSize_(target, at, Math.max(targetWidth, width));
        sheet.getRange(sourceRow, 1, 1, width).copyTo(target.getRange(at, 1, 1, width));
        target.getRange(at, tCol('현재상태') + 1).setValue('비관리(중복등록)');
        if (tCol('원본 위치') >= 0) target.getRange(at, tCol('원본 위치') + 1).setValue(name + '!' + sourceRow);
        if (tCol('보관사유') >= 0) target.getRange(at, tCol('보관사유') + 1).setValue('비관리(중복등록)');
        SpreadsheetApp.flush();
        const copied = target.getRange(at, 1, 1, targetWidth).getDisplayValues()[0];
        if (idText(copied[tCol('SKU ID')]) !== id || (nameCol >= 0 && tCol('상품명') >= 0 && idText(copied[tCol('상품명')]) !== idText(row[nameCol]))) {
          throw new Error('중복 옛 줄(SKU ' + id + ')을 비관리SKU에 복사했는지 확인하지 못했습니다. 원래 탭의 줄은 지우지 않았습니다. 비관리SKU ' + at + '행을 확인해주세요.');
        }
        existingIds[id] = true;
      }
      removals.push({ name: name, row: sourceRow });
    });
  });
  const byTab = {};
  removals.forEach(item => { (byTab[item.name] = byTab[item.name] || []).push(item.row); });
  Object.keys(byTab).forEach(name => {
    const sheet = ss.getSheetByName(name);
    byTab[name].sort((a, b) => b - a).forEach(row => sheet.deleteRow(row));
  });
  SpreadsheetApp.flush();
  return removals.length;
}

/** 옛 SKU 탭의 같은 모델 줄을 제품DB 맨 아래에 붙이고 탭에서 지운다. 옮긴 줄 수를 돌려준다. */
function moveReregistrationTabRowsToDb_(ss, db, model, trace) {
  const width = db.getLastColumn();
  const dbHeaders = db.getRange(1, 1, 1, width).getDisplayValues()[0].map(value => String(value || '').trim());
  const rows = readReregistrationTabRows_(ss, model, dbHeaders);
  if (!rows.length) return 0;
  const start = db.getLastRow() + 1;
  ensureSheetSize_(db, start + rows.length - 1, width);
  // 2026-11-04: 실적저조SKU·그 외 재등록SKU 탭에서 온 줄은 현재상태를 '재등록대상'으로 표시해서 옮긴다.
  // 표시가 없으면 옮긴 뒤 두 번째 확인에서 그 줄을 찾지 못하고 같은 모델의 정상 옵션까지 대상으로 잡아
  // "판매중지 기본 옵션만 재등록할 수 있습니다" 오류가 났다(we011520). 판매중지SKU 탭 줄은 모델 전체가 대상이라 표시하지 않는다.
  let stateColumn = dbHeaders.indexOf('현재상태');
  if (stateColumn < 0) stateColumn = dbHeaders.indexOf('SKU매칭상태');
  db.getRange(start, 1, rows.length, width).setValues(rows.map(row => row.values.map((value, i) => {
    if (i === stateColumn && row.tab.name !== '판매중지SKU') return '재등록대상';
    return row.formulas[i] || value;
  })));
  // 실패하면 되돌릴 수 있게 옮긴 줄의 원래 탭·값을 기록해 둔다.
  if (trace) { trace.start = start; trace.rows = rows; }
  const byTab = {};
  rows.forEach(row => { (byTab[row.tab.name] = byTab[row.tab.name] || []).push(row.tab.row); });
  Object.keys(byTab).forEach(name => {
    const sheet = ss.getSheetByName(name);
    byTab[name].sort((a, b) => b - a).forEach(row => sheet.deleteRow(row));
  });
  SpreadsheetApp.flush();
  return rows.length;
}

/**
 * 2026-11-04: 재등록 저장이 중간에 실패하면 제품DB로 옮겼던 줄을 원래 탭(원래 값 그대로)으로 되돌리고 제품DB의 그 줄을 지운다.
 * 되돌리기까지 실패하면 오류 문구에 알려 준다(백업 탭에 원본이 있다).
 */
function restoreReregistrationTabRows_(ss, db, trace) {
  if (!trace || !trace.rows || !trace.rows.length) return '';
  try {
    const dbHeaders = db.getRange(1, 1, 1, db.getLastColumn()).getDisplayValues()[0].map(value => String(value || '').trim());
    trace.rows.forEach(row => {
      const sheet = ss.getSheetByName(row.tab.name);
      if (!sheet) throw new Error(row.tab.name + ' 탭이 없습니다.');
      const width = sheet.getLastColumn();
      const headers = sheet.getRange(1, 1, 1, width).getDisplayValues()[0].map(value => String(value || '').trim());
      const out = headers.map(header => {
        const at = dbHeaders.indexOf(header);
        return at < 0 ? '' : (row.formulas[at] || row.values[at]);
      });
      const target = sheet.getLastRow() + 1;
      ensureSheetSize_(sheet, target, width);
      sheet.getRange(target, 1, 1, width).setValues([out]);
    });
    // 제품DB 맨 아래에 붙였던 줄(옮긴 순서 그대로)을 뒤에서부터 지운다.
    for (let i = trace.rows.length - 1; i >= 0; i--) db.deleteRow(trace.start + i);
    SpreadsheetApp.flush();
    return ' (옮긴 줄은 원래 탭으로 되돌렸습니다)';
  } catch (error) {
    return ' (옮긴 줄을 원래 탭으로 되돌리지 못했습니다: ' + String(error.message || error).slice(0, 120) + ' — 제품DB 맨 아래 줄과 백업 탭을 확인해주세요)';
  }
}

function isReregistrationPackage_(values, columns) {
  return Boolean(String(values[columns['패키지']] || '').trim()) || /패키지|랜덤발송|세트/.test(String(values[columns['상품명']] || ''));
}
/** New re-registration history cannot be reversed through the legacy SKU-link undo. */
function replacementUndoBlockedReason_(ss, model, legacySku) {
  const wantedModel = String(model || '').trim();
  if (!wantedModel) return '';
  const wantedSku = normalizeSkuId_(legacySku);
  const history = ss.getSheetByName(SKU_REPLACEMENT_SHEET);
  if (!history || history.getLastRow() < 2) return '';
  const values = history.getRange(2, 1, history.getLastRow() - 1, SKU_REPLACEMENT_HEADERS.length).getValues();
  const selectedNewModels = [];
  values.forEach(row => {
    const oldModel = String(row[1] || '').trim();
    const newModel = String(row[2] || '').trim();
    const oldSku = normalizeSkuId_(row[3]);
    if ((oldModel === wantedModel || newModel === wantedModel) && (!wantedSku || oldSku === wantedSku)
      && newModel && selectedNewModels.indexOf(newModel) < 0) selectedNewModels.push(newModel);
  });
  const protectedHistory = values.some(row => ['동일모델재등록','재등록중복정리'].includes(String(row[6] || '').trim())
    && selectedNewModels.indexOf(String(row[2] || '').trim()) >= 0);
  return protectedHistory ? '동일 모델 재등록 또는 재등록 중복 정리 이력이 있는 상품은 일반 SKU 연결취소로 복원할 수 없습니다. 기존 제품DB와 재등록 이력은 변경하지 않았습니다.' : '';
}
