import { formatThaiDate } from "@/lib/utils/date-formatter";
import { toThaiBahtText } from "@/lib/utils/thai-baht-text";
import {
  CORP_KBANK_ACCOUNT_NAME,
  CORP_KBANK_ACCOUNT_NO,
  LIMWONWIWAT_NAME_TH,
  LIMWONWIWAT_TAX_ID,
  type LeaseTemplateKind,
  type PropLandEstateRow,
  type PropLeaseContractRow,
  type PropRentalUnitRow,
  type PropTenantRow,
} from "@/types/property";

export type AutoFilledLeaseTemplateInput = {
  templateKind: LeaseTemplateKind;
  lease: PropLeaseContractRow;
  tenant: PropTenantRow | null;
  unit: PropRentalUnitRow | null;
  estate: PropLandEstateRow | null;
  entityNameTh: string;
  entityTaxId: string;
  entityAddress: string;
  bankName: string;
  bankAccountNo: string;
  bankAccountName: string;
  contractPlace?: string;
  contractDateIso?: string;
  durationYears?: number;
  lessorDisplayName?: string;
  handoverItemsNote?: string;
};

export type AutoFilledLeaseTemplate = {
  title: string;
  body: string;
  clauses: string[];
};

function dash(value: string | number | null | undefined): string {
  const raw = String(value ?? "").trim();
  return raw || "-";
}

function moneyText(amount: number): string {
  const value = Number(amount) || 0;
  return `${value.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} บาท (${toThaiBahtText(value)})`;
}

function thaiDate(iso: string | null | undefined): string {
  if (!iso) return "-";
  return formatThaiDate(iso, "long");
}

function todayIsoBangkok(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  return `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}-${parts.find((part) => part.type === "day")?.value}`;
}

function lesseeName(tenant: PropTenantRow | null): string {
  return dash(tenant?.legal_full_name || tenant?.display_name);
}

function propertyLine(unit: PropRentalUnitRow | null, estate: PropLandEstateRow | null): string {
  const house = `บ้านเลขที่ ${dash(unit?.house_no)}`;
  const address = dash(unit?.address);
  const deed = estate
    ? `โฉนดเลขที่ ${dash(estate.title_deed_no)} หน้าสำรวจ ${dash(estate.survey_page_no)} ตำบล${dash(estate.subdistrict)} อำเภอ${dash(estate.district)} จังหวัด${dash(estate.province)}`
    : "ยังไม่ผูกโฉนด";
  return `${house} ที่อยู่ ${address} ${deed}`;
}

function meterLine(lease: PropLeaseContractRow, unit: PropRentalUnitRow | null, handover: string): string {
  return [
    `มิเตอร์น้ำ ${dash(unit?.water_meter_no)} ทะเบียนผู้ใช้น้ำ ${dash(unit?.water_account_no)}`,
    `มิเตอร์ไฟ ${dash(unit?.electric_meter_no)} CA ${dash(unit?.electric_ca_no)}`,
    `เลขหน่วยน้ำวันเข้าอยู่ ${dash(lease.move_in_water_reading)} เลขหน่วยไฟวันเข้าอยู่ ${dash(lease.move_in_electric_reading)}`,
    `รายการส่งมอบ ${dash(handover || lease.handover_items_note)}`,
  ].join(" · ");
}

function whtClause(lease: PropLeaseContractRow): string {
  const mode = String(lease.wht_borne_mode || "DEDUCTED").toUpperCase();
  const rate = Number(lease.wht_rate_pct) || 0;
  if (mode === "NONE" || rate <= 0) {
    return "คู่สัญญาตกลงว่าไม่มีภาษีหัก ณ ที่จ่าย ผู้เช่าโอนค่าเช่าเต็มจำนวนตามสัญญา";
  }
  if (mode === "TENANT_BEAR_ALL") {
    return `ผู้เช่าตกลงออกภาษีหัก ณ ที่จ่ายแทนผู้ให้เช่าทั้งหมดในอัตราร้อยละ ${rate} และโอนค่าเช่าเต็มจำนวนร้อยละ 100 เข้าบัญชีผู้ให้เช่า โดยผู้เช่าเป็นผู้นำส่งภาษีตามประมวลรัษฎากร`;
  }
  return `ผู้เช่าซึ่งเป็นนิติบุคคลจะหักภาษี ณ ที่จ่ายร้อยละ ${rate} จากค่าเช่าก่อนภาษีมูลค่าเพิ่ม แล้วนำส่งกรมสรรพากร และโอนยอดสุทธิให้ผู้ให้เช่า พร้อมออกหนังสือรับรองการหักภาษี ณ ที่จ่ายให้ผู้ให้เช่า`;
}

function bankLine(input: AutoFilledLeaseTemplateInput): string {
  return `${input.bankName || "ธนาคารกสิกรไทย"} เลขที่ ${input.bankAccountNo || CORP_KBANK_ACCOUNT_NO} ชื่อบัญชี ${input.bankAccountName || CORP_KBANK_ACCOUNT_NAME}`;
}

function headerBlock(input: AutoFilledLeaseTemplateInput, title: string): string {
  const tenant = input.tenant;
  const dateIso = input.contractDateIso || todayIsoBangkok();
  return [
    title,
    `ทำสัญญาที่ ${dash(input.contractPlace || "สำนักงานบริษัท ลิ่มวรวิวัฒน์ จำกัด")}`,
    `วันที่ ${thaiDate(dateIso)}`,
    "",
    `ผู้ให้เช่า: ${dash(input.lessorDisplayName || `${input.entityNameTh || LIMWONWIWAT_NAME_TH} โดย นายณัฐวัฒน์ ลิ่มวรวิวัฒน์ กรรมการผู้มีอำนาจ`)}`,
    `เลขประจำตัวผู้เสียภาษี/ทะเบียนนิติบุคคล ${dash(input.entityTaxId || LIMWONWIWAT_TAX_ID)}`,
    `ที่อยู่ผู้ให้เช่า ${dash(input.entityAddress)}`,
    "",
    `ผู้เช่า: ${lesseeName(tenant)}`,
    `เลขบัตรประชาชน/ทะเบียนนิติบุคคล ${dash(tenant?.tax_id_or_citizen_id)}`,
    `ที่อยู่ตามบัตร/ที่จดทะเบียน ${dash(tenant?.registered_address)}`,
    `โทรศัพท์ ${dash(tenant?.phone)}`,
    "",
    `ทรัพย์สินที่เช่า: ${propertyLine(input.unit, input.estate)}`,
    meterLine(input.lease, input.unit, input.handoverItemsNote || ""),
  ].join("\n");
}

function signatureBlock(): string {
  return [
    "",
    "คู่สัญญาได้อ่านและเข้าใจข้อความในสัญญานี้โดยตลอดแล้ว จึงลงลายมือชื่อไว้เป็นหลักฐานต่อหน้าพยาน",
    "",
    "ลงชื่อ ................................................ ผู้ให้เช่า",
    "ลงชื่อ ................................................ ผู้เช่า",
    "ลงชื่อ ................................................ พยาน",
    "ลงชื่อ ................................................ พยาน",
  ].join("\n");
}

function residentialClauses(input: AutoFilledLeaseTemplateInput): string[] {
  const lease = input.lease;
  const years = input.durationYears || 1;
  const lateFee = Number(lease.late_fee_per_month) || 500;
  return [
    `ข้อ 1 ทรัพย์สินและระยะเวลาเช่าเพื่ออยู่อาศัย ผู้ให้เช่าตกลงให้เช่า และผู้เช่าตกลงเช่าทรัพย์สินตามรายละเอียดข้างต้น เพื่อใช้เป็นที่อยู่อาศัย มีกำหนด ${years} ปี เริ่มวันที่ ${thaiDate(lease.start_date)} ถึงวันที่ ${thaiDate(lease.end_date)}`,
    `ข้อ 2 เงินประกันความเสียหาย ผู้เช่าวางเงินประกันจำนวน ${moneyText(Number(lease.agreed_deposit_amount) || 0)} ผู้ให้เช่าจะคืนเงินประกันหลังผู้เช่าส่งมอบทรัพย์สินคืน โดยหักค่าน้ำ ค่าไฟ ค่าซ่อมแซมความเสียหาย และหนี้ค้างชำระได้`,
    `ข้อ 3 กำหนดชำระค่าเช่า ผู้เช่าตกลงชำระค่าเช่ารายเดือนจำนวน ${moneyText(lease.monthly_rent)} ภายในวันที่ ${lease.billing_due_day} ของทุกเดือน โดยโอนเข้าบัญชี ${bankLine(input)} และผู้เช่าเป็นผู้ชำระค่าน้ำประปาและค่าไฟฟ้าเองโดยตรงกับหน่วยงานผู้ให้บริการ`,
    "ข้อ 4 การดูแลรักษา ผู้เช่าต้องดูแลรักษาทรัพย์สินเสมือนวิญญูชน และห้ามดัดแปลง ต่อเติม หรือเปลี่ยนแปลงโครงสร้างโดยไม่ได้รับอนุญาตเป็นหนังสือจากผู้ให้เช่า",
    "ข้อ 5 ห้ามให้เช่าช่วง ผู้เช่าต้องไม่นำทรัพย์สินออกให้เช่าช่วง และต้องไม่ใช้ทรัพย์สินในการกระทำที่ผิดกฎหมายหรือก่อความเดือดร้อนรำคาญแก่ผู้อื่น",
    `ข้อ 6 สิทธิบอกเลิกสัญญา หากผู้เช่าผิดนัดชำระค่าเช่าหรือผิดสัญญาข้อใดข้อหนึ่ง ผู้ให้เช่ามีสิทธิบอกเลิกสัญญาและเรียกให้ผู้เช่าออกจากทรัพย์สินได้ ทั้งนี้ค่าปรับชำระล่าช้าเท่ากับ ${moneyText(lateFee)} ต่อเดือนที่ค้างชำระ`,
    `ข้อ 7 การส่งมอบทรัพย์สินและเลขมิเตอร์วันเข้าอยู่ คู่สัญญารับทราบเลขมิเตอร์และรายการส่งมอบตามที่ระบุในสัญญานี้ ${whtClause(lease)}`,
  ];
}

function commercialClauses(input: AutoFilledLeaseTemplateInput): string[] {
  const lease = input.lease;
  const years = input.durationYears || 3;
  const lateFee = Number(lease.late_fee_per_month) || 500;
  const rent = moneyText(lease.monthly_rent);
  const deposit = moneyText(Number(lease.agreed_deposit_amount) || 0);
  return [
    `ข้อ 1 ระยะเวลาเช่า ผู้ให้เช่าตกลงให้เช่าทรัพย์สินมีกำหนด ${years} ปี เริ่มวันที่ ${thaiDate(lease.start_date)} ถึงวันที่ ${thaiDate(lease.end_date)}`,
    `ข้อ 2 วัตถุประสงค์การเช่า ผู้เช่าเช่าทรัพย์สินเพื่อใช้ในกิจการ ${dash(lease.lease_usage_purpose)} ตามที่ระบุในสัญญา และจะไม่ใช้ผิดวัตถุประสงค์`,
    `ข้อ 3 ค่าเช่ารายเดือนและภาษีหัก ณ ที่จ่าย ผู้เช่าตกลงชำระค่าเช่าเดือนละ ${rent} ภายในวันที่ ${lease.billing_due_day} โดยโอนเข้าบัญชี ${bankLine(input)} ${whtClause(lease)}`,
    `ข้อ 4 เงินประกันการเช่า ผู้เช่าวางเงินประกันจำนวน ${deposit} เพื่อเป็นประกันการปฏิบัติตามสัญญา และผู้ให้เช่าจะคืนให้เมื่อสัญญาสิ้นสุดหลังหักหนี้และค่าเสียหาย`,
    "ข้อ 5 ห้ามเช่าช่วง ผู้เช่าจะไม่นำทรัพย์สินออกให้บุคคลอื่นเช่าช่วง เว้นแต่บริษัทในเครือที่แจ้งผู้ให้เช่าเป็นหนังสือและได้รับความยินยอม",
    "ข้อ 6 สิทธิเข้าตรวจตรา ผู้ให้เช่าหรือตัวแทนมีสิทธิเข้าตรวจตราทรัพย์สินในเวลาอันสมควร โดยแจ้งผู้เช่าล่วงหน้าตามสมควร",
    "ข้อ 7 ห้ามดัดแปลงต่อเติม ผู้เช่าจะไม่ดัดแปลงหรือต่อเติมโดยไม่ได้รับอนุญาตเป็นหนังสือ และสิ่งปลูกสร้างที่ติดตรึงตราอยู่กับที่ให้ตกเป็นของผู้ให้เช่าเมื่อสัญญาสิ้นสุด เว้นแต่ตกลงเป็นอย่างอื่น",
    "ข้อ 8 การสงวนรักษาทรัพย์สิน ผู้เช่าต้องสงวนรักษาทรัพย์สินให้อยู่ในสภาพเรียบร้อย และรับผิดชอบความชำรุดที่เกิดจากการใช้งานผิดปกติ",
    "ข้อ 9 การทำประกันวินาศภัย หากมีการทำประกันวินาศภัยสำหรับทรัพย์สิน ให้ผู้ให้เช่าเป็นผู้รับประโยชน์ตามกรมธรรม์ เว้นแต่คู่สัญญาตกลงเป็นอย่างอื่น",
    "ข้อ 10 ภาษีที่ดิน ภาษีป้าย และค่าธรรมเนียม ผู้เช่ารับผิดชอบภาษีที่ดินและสิ่งปลูกสร้างในส่วนที่ใช้ประโยชน์ ภาษีป้าย และค่าธรรมเนียมที่เกี่ยวข้องกับกิจการของผู้เช่า ตามที่กฎหมายหรือสัญญาที่ดินกำหนด",
    "ข้อ 11 ความรับผิดในความเสียหายของบริวาร ผู้เช่าต้องรับผิดในความเสียหายที่เกิดจากตนเอง บริวาร ลูกจ้าง หรือผู้ที่อยู่อาศัยหรือใช้ทรัพย์สินร่วมกับผู้เช่า",
    `ข้อ 12 ค่าปรับชำระล่าช้า หากผู้เช่าชำระค่าเช่าล่าช้า ผู้เช่ายินยอมชำระค่าปรับเดือนละ ${moneyText(lateFee)} โดยไม่ตัดสิทธิผู้ให้เช่าในการบอกเลิกสัญญา`,
    "ข้อ 13 ค่าซ่อมแซมเล็กน้อย ผู้เช่ารับผิดชอบค่าซ่อมแซมเล็กน้อยอันเกิดจากการใช้งานตามปกติ ส่วนการซ่อมโครงสร้างหลักเป็นหน้าที่ผู้ให้เช่า เว้นแต่ความเสียหายเกิดจากผู้เช่า",
    "ข้อ 14 ค่าน้ำประปา ไฟฟ้า และโทรศัพท์ ผู้เช่าเป็นผู้ชำระค่าน้ำประปา ค่าไฟฟ้า ค่าโทรศัพท์ และสาธารณูปโภคอื่นที่ใช้ในทรัพย์สินเองโดยตรง",
    "ข้อ 15 การส่งมอบคืน ผู้เช่าต้องส่งมอบทรัพย์สินคืนภายใน 30 วันนับแต่วันสัญญาสิ้นสุดหรือถูกบอกเลิก พร้อมกุญแจและรายการส่งมอบ",
    "ข้อ 16 สิทธิบอกเลิกสัญญา หากฝ่ายใดผิดสัญญาในข้อสำคัญ อีกฝ่ายมีสิทธิบอกเลิกสัญญาและเรียกค่าเสียหายได้ตามกฎหมาย",
    "ข้อ 17 สิทธิต่อสัญญา ผู้เช่ามีสิทธิขอต่อสัญญาคราวละ 3 ปี โดยแจ้งความประสงค์เป็นหนังสือล่วงหน้าไม่น้อยกว่า 30 วันก่อนสัญญาสิ้นสุด และผู้ให้เช่าจะพิจารณาตามเงื่อนไขขณะนั้น",
    "ข้อ 18 สิทธิพาผู้เช่าใหม่เข้าชม ในช่วง 30 วันก่อนสัญญาสิ้นสุด ผู้ให้เช่ามีสิทธินำผู้สนใจเช่ารายใหม่เข้าชมทรัพย์สินในเวลาอันสมควร",
    "ข้อ 19 การตรวจรับมอบสภาพปกติ เมื่อส่งมอบคืน คู่สัญญาจะตรวจรับสภาพทรัพย์สินร่วมกัน โดยผู้เช่าต้องคืนในสภาพปกติ เว้นแต่ความเสื่อมตามอายุการใช้งาน",
    "ข้อ 20 ห้ามก่อความเดือดร้อนรำคาญ ผู้เช่าต้องไม่ก่อเสียง กลิ่น หรือการกระทำอันเป็นที่เดือดร้อนรำคาญแก่ผู้ให้เช่าหรือผู้อยู่อาศัยข้างเคียง",
    `ข้อ 21 สิทธิขนย้าย ปิดกั้น และเบี้ยปรับอยู่เกินกำหนด หากผู้เช่าไม่ออกจากทรัพย์สินเมื่อสัญญาสิ้นสุด ผู้ให้เช่ามีสิทธิดำเนินการตามกฎหมาย รวมทั้งเรียกเบี้ยปรับการอยู่เกินกำหนดในอัตรา 3 เท่าของค่าเช่ารายเดือน และขนย้ายทรัพย์สินของผู้เช่าได้ตามสมควร`,
    "ข้อ 22 คำรับรองสิทธิผู้ให้เช่า ผู้ให้เช่ารับรองว่ามีสิทธิให้เช่าทรัพย์สิน และหากมีการซื้อขายหรือโอนกรรมสิทธิ์ ผู้ให้เช่าจะแจ้งผู้เช่าเพื่อให้สัญญาเช่ายังคงผูกพันผู้รับโอนตามกฎหมาย",
  ];
}

function addendumClauses(input: AutoFilledLeaseTemplateInput): string[] {
  const lease = input.lease;
  const tenant = input.tenant;
  const unit = input.unit;
  return [
    "ข้อ 1 คู่สัญญายืนยันว่าเอกสารสัญญาเช่าฉบับกระดาษเดิมสูญหายจากอุทกภัยปี 2568 จึงทำบันทึกนี้เพื่อยืนยันข้อมูลสัญญา เงินประกันเดิม และการเปลี่ยนบัญชีรับชำระค่าเช่า",
    `ข้อ 2 ข้อมูลผู้เช่า ชื่อ ${lesseeName(tenant)} เลขบัตร/ทะเบียน ${dash(tenant?.tax_id_or_citizen_id)} ที่อยู่ ${dash(tenant?.registered_address)} โทร ${dash(tenant?.phone)}`,
    `ข้อ 3 ทรัพย์สิน บ้านเลขที่ ${dash(unit?.house_no)} รหัสประจำบ้าน ${dash(unit?.house_reg_code_11)} ${propertyLine(unit, input.estate)}`,
    `ข้อ 4 มิเตอร์น้ำ-ไฟ ${meterLine(lease, unit, input.handoverItemsNote || "")}`,
    `ข้อ 5 ค่าเช่ารายเดือน ${moneyText(lease.monthly_rent)} ชำระภายในวันที่ ${lease.billing_due_day} ของทุกเดือน`,
    `ข้อ 6 เงินประกันเดิมที่ทั้งสองฝ่ายยืนยันตรงกันจำนวน ${moneyText(Number(lease.agreed_deposit_amount) || 0)} สถานะการยืนยัน ${dash(lease.deposit_verification_status)} หลักฐาน ${dash(lease.deposit_evidence_note)}`,
    `ข้อ 7 ตั้งแต่วันที่ 1 มกราคม 2570 ผู้เช่าตกลงโอนค่าเช่าเข้าบัญชี ${bankLine(input)} ${whtClause(lease)}`,
    "ข้อ 8 บันทึกนี้ทำขึ้นสองฉบับมีข้อความตรงกัน คู่สัญญายึดถือไว้ฝ่ายละฉบับ และลงลายมือชื่อไว้เป็นหลักฐาน",
  ];
}

export function buildAutoFilledLeaseTemplate(input: AutoFilledLeaseTemplateInput): AutoFilledLeaseTemplate {
  const kind = input.templateKind;
  const title = kind === "COMMERCIAL_LAND_22CL"
    ? "สัญญาเช่าที่ดิน/อาคารพาณิชย์/นิติบุคคล"
    : kind === "POST_FLOOD_ADDENDUM"
      ? "บันทึกยืนยันข้อมูลสัญญาเช่า เงินประกันเดิม และการเปลี่ยนบัญชีรับชำระค่าเช่า"
      : "สัญญาเช่าบ้าน/ห้องชุดเพื่ออยู่อาศัย";
  const clauses = kind === "COMMERCIAL_LAND_22CL"
    ? commercialClauses(input)
    : kind === "POST_FLOOD_ADDENDUM"
      ? addendumClauses(input)
      : residentialClauses(input);
  const body = [headerBlock(input, title), "", ...clauses, signatureBlock()].join("\n");
  return { title, body, clauses };
}

export function buildTenantVerificationLineSummary(input: {
  lease: PropLeaseContractRow;
  tenant: PropTenantRow | null;
  unit: PropRentalUnitRow | null;
}): string {
  const tenant = input.tenant;
  const unit = input.unit;
  const lease = input.lease;
  return [
    "สรุปข้อมูลสัญญาเช่าเพื่อให้ผู้เช่าตรวจก่อนลงนาม",
    `• ชื่อผู้เช่า: ${lesseeName(tenant)}`,
    `• เลขบัตร/ทะเบียน: ${dash(tenant?.tax_id_or_citizen_id)}`,
    `• ที่อยู่: ${dash(tenant?.registered_address)}`,
    `• โทรศัพท์: ${dash(tenant?.phone)}`,
    `• บ้านเลขที่: ${dash(unit?.house_no)}`,
    `• ค่าเช่ารายเดือน: ${moneyText(lease.monthly_rent)}`,
    `• เงินประกัน: ${moneyText(Number(lease.agreed_deposit_amount) || 0)}`,
    `• มิเตอร์น้ำ: ${dash(unit?.water_meter_no)} / ทะเบียน ${dash(unit?.water_account_no)}`,
    `• มิเตอร์ไฟ: ${dash(unit?.electric_meter_no)} / CA ${dash(unit?.electric_ca_no)}`,
    "หากข้อมูลถูกต้อง กรุณายืนยันกลับในแชทนี้ก่อนลงนามสัญญา",
  ].join("\n");
}
