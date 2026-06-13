// ==========================================================================
// 완충 용액 실험실 핵심 로직 및 시뮬레이션 (app.js)
// 테슬라 디자인 시스템 및 한국어 현지화 반영
// ==========================================================================

// --- 1. 상태 정의 (State Management) ---
const state = {
    currentStage: 1,
    
    // 조작 변수 (초기 농도)
    initHA: 0.10, // 아세트산 농도 (M)
    initA: 0.10,  // 아세트산 이온 농도 (M)

    // 용액 내 농도 (첨가 반응 평형 계산 결과)
    HA: 0.10,
    A: 0.10,
    H: 1.75e-5, // [H+]
    OH: 5.71e-10, // [OH-]
    pH: 4.76,

    // 외부 첨가 물질 누적량
    addedHCl: 0.0,
    addedNaOH: 0.0,

    // 게이지 애니메이션 보간용 변수
    targetpH: 4.76,
    currentDisplayedpH: 4.76,
    
    // 미션 및 테스트 제어
    isTesting: false,
    testSubstance: null, // 'acid' or 'base'
    isStageCleared: false,
    
    // 이온/분자 파티클 리스트
    particles: []
};

// --- 2. 스테이지 사양 정의 ---
const STAGES = {
    1: {
        title: "목표 pH 조절 미션",
        desc: "아세트산([HA])과 아세트산 이온([A⁻]) 농도를 조절하여 초기 <strong>pH 5.20 (±0.05)</strong>을 충족하십시오.",
        hint: "pH = pKₐ + log([A⁻]/[HA]) 관계를 기초로 계산을 유도할 수 있습니다. 시스템 기준 pKₐ는 4.76이며, 두 농도의 비율([A⁻]/[HA])이 약 2.75가 될 때 목표 수치에 접근합니다.",
        needTest: false,
        checkTargetPH: (ph) => Math.abs(ph - 5.20) <= 0.05,
        checkTestSuccess: () => true
    },
    2: {
        title: "산성 내성 장치 설계",
        desc: "초기 <strong>pH 4.76 (±0.05)</strong>을 형성한 상태에서, <strong>강산(HCl 0.02 M) 주입 테스트</strong>를 견뎌내어 pH 변동 폭을 <strong>0.20 이내</strong>로 억제하십시오.",
        hint: "초기 아세트산과 아세트산 이온의 비율을 1:1로 설정하면 pH는 4.76이 됩니다. 다만, 각 시약의 절대 농도가 낮을 경우(예: 0.02 M) 주입된 강산 이온에 의해 완충 작용이 붕괴하므로, 시약의 농도 용량을 키워야 합니다.",
        needTest: true,
        testAmount: 0.02,
        testType: 'acid',
        checkTargetPH: (ph) => Math.abs(ph - 4.76) <= 0.05,
        checkTestSuccess: (initialPH, finalPH) => {
            return (initialPH - finalPH) <= 0.20;
        }
    },
    3: {
        title: "대용량 양방향 완충계 구축",
        desc: "초기 <strong>pH 4.50 (±0.05)</strong>을 유지하면서, <strong>강산(HCl 0.05 M)</strong> 또는 <strong>강염기(NaOH 0.05 M)</strong>를 첨가해도 pH 변화를 <strong>0.15 이내</strong>로 유지하는 계를 완성하십시오.",
        hint: "목표 pH인 4.50은 pKₐ(4.76)보다 약간 낮으므로 산성의 비율이 커야 합니다. 이 상태에서 강산과 강염기(각 0.05 M)의 두 유입 자극을 모두 방어하려면 두 시약 슬라이더의 설정값을 최대 수준(예: 0.70 M 이상)으로 높여 완충 용량을 극대화해야 합니다.",
        needTest: true,
        testAmount: 0.05,
        testType: 'both',
        testPassedAcid: false,
        testPassedBase: false,
        checkTargetPH: (ph) => Math.abs(ph - 4.50) <= 0.05,
        checkTestSuccess: (initialPH, finalPH) => {
            return Math.abs(initialPH - finalPH) <= 0.15;
        }
    }
};

// --- 3. 화학 분석 엔진 (Chemical Equilibrium Solver) ---
const Ka = 1.75e-5; // 아세트산 해리상수
const Kw = 1e-14;   // 물 이온화상수

/**
 * 전하 균형 방정식 기반 [H+] 탐색 솔버 (이진 탐색 기법 적용)
 */
function solveH(C_HA, C_A, C_HCl, C_NaOH) {
    const Ctot = C_HA + C_A;
    const Cnet = C_A + C_NaOH - C_HCl;

    let low = 1e-16;
    let high = 10.0;
    
    for (let i = 0; i < 50; i++) {
        let mid = (low + high) / 2;
        let val = mid + Cnet - Kw / mid - Ctot * Ka / (Ka + mid);
        if (val < 0) {
            low = mid;
        } else {
            high = mid;
        }
    }
    return (low + high) / 2;
}

/**
 * 평형 상태 계산 및 상태 변수 업데이트
 */
function recalculateSystem() {
    state.H = solveH(state.initHA, state.initA, state.addedHCl, state.addedNaOH);
    state.OH = Kw / state.H;
    const Ctot = state.initHA + state.initA;
    state.A = Ctot * (Ka / (Ka + state.H));
    state.HA = Ctot * (state.H / (Ka + state.H));
    
    state.pH = -Math.log10(state.H);
    state.targetpH = state.pH;
}

// --- 4. 입자 시뮬레이션 및 캔버스 렌더링 ---
const canvas = document.getElementById("flask-canvas");
const ctx = canvas.getContext("2d");

class Particle {
    constructor(type, x, y) {
        this.type = type; // 'HA', 'A', 'H', 'OH'
        this.x = x;
        this.y = y;
        this.r = type === 'H' || type === 'OH' ? 3.5 : 5.5; // 플랫한 느낌을 주는 미세 반경 조정
        
        const speed = type === 'H' || type === 'OH' ? 1.4 : 0.5;
        const angle = Math.random() * Math.PI * 2;
        this.vx = Math.cos(angle) * speed;
        this.vy = Math.sin(angle) * speed;
    }

    update(liquidY) {
        this.x += this.vx;
        this.y += this.vy;

        const minY = liquidY + this.r;
        const maxY = 230 - this.r;

        if (this.y < minY) {
            this.y = minY;
            this.vy = -this.vy;
        } else if (this.y > maxY) {
            this.y = maxY;
            this.vy = -this.vy;
        }

        const yOffset = this.y - 90;
        const minX = 115 - yOffset * (4/9) + this.r + 4;
        const maxX = 165 + yOffset * (4/9) - this.r - 4;

        if (this.x < minX) {
            this.x = minX;
            this.vx = -this.vx;
        } else if (this.x > maxX) {
            this.x = maxX;
            this.vx = -this.vx;
        }

        this.vx += (Math.random() - 0.5) * 0.08;
        this.vy += (Math.random() - 0.5) * 0.08;

        const maxV = this.type === 'H' || this.type === 'OH' ? 2.2 : 0.8;
        const speed = Math.hypot(this.vx, this.vy);
        if (speed > maxV) {
            this.vx = (this.vx / speed) * maxV;
            this.vy = (this.vy / speed) * maxV;
        }
    }

    draw() {
        ctx.beginPath();
        ctx.arc(this.x, this.y, this.r, 0, Math.PI * 2);
        
        // 플랫 컬러 매핑 (테슬라 디자인 리소스)
        if (this.type === 'HA') {
            ctx.fillStyle = '#3E6AE1'; // 테슬라 일렉트릭 블루
        } else if (this.type === 'A') {
            ctx.fillStyle = '#171A20'; // 카본 다크
        } else if (this.type === 'H') {
            ctx.fillStyle = '#5C5E62'; // 퓨터
        } else {
            ctx.fillStyle = '#D0D1D2'; // 연한 실버
        }
        
        // 그림자 효과 비활성화 (테슬라 가이드라인 적용)
        ctx.shadowBlur = 0;
        ctx.fill();
    }
}

/**
 * 평형 농도 변화량에 비례하여 캔버스 입자 리스트 동적 제어
 */
function updateParticles() {
    const liquidY = getLiquidY();
    
    const targetHA = Math.max(1, Math.round(state.HA * 35));
    const targetA = Math.max(1, Math.round(state.A * 35));
    
    let targetH = 0;
    if (state.pH < 4.0) targetH = 5;
    else if (state.pH < 4.5) targetH = 3;
    else if (state.pH < 5.0) targetH = 2;
    else if (state.pH < 6.0) targetH = 1;
    
    let targetOH = 0;
    if (state.pH > 7.5) targetOH = 3;
    else if (state.pH > 6.5) targetOH = 2;
    else if (state.pH > 5.5) targetOH = 1;

    const counts = { HA: 0, A: 0, H: 0, OH: 0 };
    state.particles.forEach(p => counts[p.type]++);

    const addParticles = (type, targetCount) => {
        while (counts[type] < targetCount) {
            const y = liquidY + Math.random() * (220 - liquidY);
            const yOffset = y - 90;
            const minX = 115 - yOffset * (4/9) + 10;
            const maxX = 165 + yOffset * (4/9) - 10;
            const x = minX + Math.random() * (maxX - minX);
            
            state.particles.push(new Particle(type, x, y));
            counts[type]++;
        }
    };

    const removeParticles = (type, targetCount) => {
        let indices = [];
        state.particles.forEach((p, idx) => {
            if (p.type === type) indices.push(idx);
        });
        
        while (indices.length > targetCount) {
            const removeIdx = indices.pop();
            state.particles.splice(removeIdx, 1);
        }
    };

    const types = ['HA', 'A', 'H', 'OH'];
    const targets = { HA: targetHA, A: targetA, H: targetH, OH: targetOH };
    
    types.forEach(t => {
        if (counts[t] < targets[t]) {
            addParticles(t, targets[t]);
        } else if (counts[t] > targets[t]) {
            removeParticles(t, targets[t]);
        }
    });
}

function getLiquidY() {
    const totalAdded = state.addedHCl + state.addedNaOH;
    return 140 - Math.min(40, totalAdded * 350); 
}

/**
 * 톤다운된 지시약 수용액 파스텔 투명 색상 반환 (테슬라 디자인 적용)
 */
function getIndicatorColor(ph) {
    let r, g, b;
    if (ph <= 3.5) {
        // Soft Red
        const t = Math.max(0, (ph - 3.0) / 0.5);
        r = 230 - t * 10;
        g = 90 + t * 40;
        b = 90 - t * 40;
    } else if (ph <= 4.8) {
        // Soft Orange
        const t = (ph - 3.5) / 1.3;
        r = 220;
        g = 130 + t * 40;
        b = 50 + t * 30;
    } else if (ph <= 6.0) {
        // Soft Yellow
        const t = (ph - 4.8) / 1.2;
        r = 220 - t * 40;
        g = 170 + t * 30;
        b = 80 + t * 40;
    } else if (ph <= 7.0) {
        // Soft Greenish Yellow
        const t = (ph - 6.0) / 1.0;
        r = 180 - t * 100;
        g = 200 + t * 10;
        b = 120 + t * 40;
    } else {
        // Soft Blue
        const t = Math.min(1.0, (ph - 7.0) / 2.0);
        r = 80 + t * 50;
        g = 210 - t * 90;
        b = 160 + t * 40;
    }
    
    return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, 0.22)`;
}

/**
 * Canvas 프레임 드로잉 루프
 */
function renderFlask() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    
    const liquidY = getLiquidY();
    const liquidColor = getIndicatorColor(state.currentDisplayedpH);
    
    // 1. 용액 리퀴드 그리기
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(115, 45);
    ctx.lineTo(165, 45);
    ctx.lineTo(165, 90);
    ctx.lineTo(225, 225);
    ctx.quadraticCurveTo(225, 235, 215, 235);
    ctx.lineTo(65, 235);
    ctx.quadraticCurveTo(55, 235, 55, 225);
    ctx.lineTo(115, 90);
    ctx.closePath();
    ctx.clip();
    
    // 플랫 용액 채우기
    ctx.fillStyle = liquidColor;
    ctx.fillRect(40, liquidY, 200, 240 - liquidY);
    
    // 심플한 표면선
    ctx.beginPath();
    ctx.ellipse(140, liquidY, 65 * ((235 - liquidY)/145 + 0.3), 5, 0, 0, Math.PI * 2);
    ctx.fillStyle = getIndicatorColor(state.currentDisplayedpH).replace("0.22", "0.35");
    ctx.fill();

    // 파티클
    state.particles.forEach(p => {
        p.update(liquidY);
        p.draw();
    });
    ctx.restore();
    
    // 2. 테슬라 스타일의 얇고 깔끔한 비커 프레임 라인 (Carbon Dark 계열 투명도 반영)
    ctx.beginPath();
    ctx.moveTo(113, 40);
    ctx.lineTo(167, 40);
    ctx.lineTo(167, 90);
    ctx.lineTo(228, 226);
    ctx.quadraticCurveTo(231, 238, 215, 238);
    ctx.lineTo(65, 238);
    ctx.quadraticCurveTo(49, 238, 52, 226);
    ctx.lineTo(113, 90);
    ctx.closePath();
    
    ctx.strokeStyle = "rgba(23, 26, 32, 0.4)"; // 다크 그레이 아웃라인
    ctx.lineWidth = 2.5;
    ctx.stroke();
    
    // 입구 원형 림
    ctx.beginPath();
    ctx.ellipse(140, 40, 27, 4, 0, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(23, 26, 32, 0.4)";
    ctx.lineWidth = 2;
    ctx.stroke();
    
    // 얇고 정돈된 반사광 (글래스 그림자 제거 및 외형선 위주 표현)
    ctx.beginPath();
    ctx.moveTo(72, 222);
    ctx.lineTo(116, 118);
    ctx.strokeStyle = "rgba(23, 26, 32, 0.08)";
    ctx.lineWidth = 4;
    ctx.stroke();

    requestAnimationFrame(renderFlask);
}

// --- 5. SVG Donut Chart 연동 ---
function updateDonutChart() {
    const totalCon = state.HA + state.A;
    const haPercent = (state.HA / totalCon) * 100;
    const aPercent = (state.A / totalCon) * 100;
    
    const circumference = 282.74;
    
    const ringHA = document.getElementById("ring-ha");
    const ringA = document.getElementById("ring-a");
    const ringH = document.getElementById("ring-h");
    const ringOH = document.getElementById("ring-oh");
    
    const haLen = (haPercent / 100) * circumference;
    const aLen = (aPercent / 100) * circumference;
    
    ringHA.style.strokeDasharray = `${haLen} ${circumference}`;
    ringHA.style.strokeDashoffset = 0;
    
    ringA.style.strokeDasharray = `${aLen} ${circumference}`;
    ringA.style.strokeDashoffset = -haLen;
    
    // 극소량의 링(H+, OH-)은 얇은 지시 라인으로 표시하며 도넛 내부 텍스트를 업데이트
    const label = document.querySelector(".donut-label .label-desc");
    label.innerHTML = `HA : A⁻ 비율<br><strong style="color:var(--color-heading); font-size:13px; font-weight: 500;">${Math.round(haPercent)} : ${Math.round(aPercent)}</strong>`;
}

// --- 6. UI 게이지 및 텍스트 리프레시 ---
function updateGaugeAndDigitalDisplay() {
    const ph = state.currentDisplayedpH;
    
    document.getElementById("ph-val").innerText = ph.toFixed(2);
    
    // 바늘 제어 (눈금선 각도 최적화)
    const needleAngle = -90 + (ph / 14) * 180;
    document.getElementById("gauge-needle").setAttribute("transform", `rotate(${needleAngle} 100 100)`);
    
    // 게이지 채우기선 (235.6 둘레 기준)
    const fillDashoffset = 235.6 - (ph / 14) * 235.6;
    document.getElementById("gauge-fill").style.strokeDashoffset = fillDashoffset;
}

function animateDisplays() {
    const diff = state.targetpH - state.currentDisplayedpH;
    if (Math.abs(diff) > 0.005) {
        state.currentDisplayedpH += diff * 0.1;
    } else {
        state.currentDisplayedpH = state.targetpH;
    }
    
    updateGaugeAndDigitalDisplay();
    
    if (Math.abs(diff) > 0.005) {
        requestAnimationFrame(animateDisplays);
    }
}

function updateUI() {
    document.getElementById("val-ha").innerText = `${state.initHA.toFixed(2)} M`;
    document.getElementById("val-a").innerText = `${state.initA.toFixed(2)} M`;
    
    document.getElementById("slide-ha").value = state.initHA;
    document.getElementById("slide-a").value = state.initA;
    
    const statusLabel = document.getElementById("solution-status-label");
    const netStrong = state.addedNaOH - state.addedHCl;
    
    if (netStrong === 0) {
        statusLabel.innerText = "초기 완충계 용액";
        statusLabel.style.color = "var(--color-muted)";
    } else if (netStrong < 0) {
        statusLabel.innerText = `강산(HCl ${Math.abs(netStrong).toFixed(2)}M) 첨가됨`;
        statusLabel.style.color = "var(--color-heading)";
    } else {
        statusLabel.innerText = `강염기(NaOH ${netStrong.toFixed(2)}M) 첨가됨`;
        statusLabel.style.color = "var(--tesla-blue)";
    }

    animateDisplays();
    updateParticles();
    updateDonutChart();
    checkMissionStatus();
}

// --- 7. 스테이지 및 미션 이벤트 처리 ---

function changeStage(stageNum) {
    if (state.isTesting) return;
    
    state.currentStage = stageNum;
    state.isStageCleared = false;
    
    for(let i=1; i<=3; i++) {
        const btn = document.getElementById(`btn-stage-${i}`);
        if(i === stageNum) btn.classList.add("active");
        else btn.classList.remove("active");
    }
    
    resetExperiment();
}

function resetExperiment() {
    state.addedHCl = 0.0;
    state.addedNaOH = 0.0;
    state.isTesting = false;
    state.testSubstance = null;
    
    recalculateSystem();
    state.currentDisplayedpH = state.pH;
    
    const config = STAGES[state.currentStage];
    document.getElementById("mission-badge").innerText = `STAGE ${state.currentStage}`;
    document.getElementById("mission-title").innerText = config.title;
    document.getElementById("mission-desc").innerHTML = config.desc;
    document.getElementById("stage-hint").innerHTML = config.hint;
    
    const checklistTest = document.getElementById("check-buffer-test");
    const injectControls = document.getElementById("injection-section");
    const resultContainer = document.getElementById("result-container");
    
    if (config.needTest) {
        checklistTest.style.display = "flex";
        injectControls.style.display = "block";
        document.getElementById("check-buffer-text").innerText = `외부 시약(${config.testType === 'acid' ? 'HCl' : 'HCl 및 NaOH'}) 첨가 시 완충 변동 제한 충족`;
        
        if (state.currentStage === 3) {
            config.testPassedAcid = false;
            config.testPassedBase = false;
        }
    } else {
        checklistTest.style.display = "none";
        injectControls.style.display = "none";
    }
    
    resultContainer.style.display = "none";
    
    document.getElementById("slide-ha").disabled = false;
    document.getElementById("slide-a").disabled = false;
    document.getElementById("btn-inject-acid").disabled = false;
    document.getElementById("btn-inject-base").disabled = false;
    
    updateUI();
}

/**
 * 테슬라 톤앤매너를 반영하여 이모지를 배제하고 텍스트 기호와 엄밀한 어조를 적용
 */
function checkMissionStatus() {
    const config = STAGES[state.currentStage];
    const initialpH = -Math.log10(solveH(state.initHA, state.initA, 0, 0));
    
    const iconPH = document.querySelector("#check-ph-target .check-icon");
    const itemPH = document.getElementById("check-ph-target");
    
    const isInitialOK = config.checkTargetPH(initialpH);
    if (isInitialOK) {
        iconPH.innerText = "[완료]";
        itemPH.classList.add("done");
    } else {
        iconPH.innerText = "[대기]";
        itemPH.classList.remove("done");
    }
    
    if (config.needTest) {
        const iconTest = document.querySelector("#check-buffer-test .check-icon");
        const itemTest = document.getElementById("check-buffer-test");
        
        if (state.currentStage === 2) {
            if (state.addedHCl > 0) {
                const finalpH = state.pH;
                const isCleared = isInitialOK && config.checkTestSuccess(initialpH, finalpH);
                
                if (isCleared) {
                    iconTest.innerText = "[완료]";
                    itemTest.classList.add("done");
                    showResult(true, "완충 작용 성공: 아세트산 이온이 수소 이온의 충격을 차단하여 급격한 pH 강하를 방어했습니다.");
                } else {
                    iconTest.innerText = "[실패]";
                    itemTest.classList.remove("done");
                    showResult(false, "완충 실패: 설정 농도가 한계 이하이므로 완충 성능 기준을 위반했습니다.");
                }
            } else {
                iconTest.innerText = "[대기]";
                itemTest.classList.remove("done");
            }
        } else if (state.currentStage === 3) {
            if (config.testPassedAcid && config.testPassedBase) {
                iconTest.innerText = "[완료]";
                itemTest.classList.add("done");
                showResult(true, "완충 장치 충족: 고용량 완충 설계를 바탕으로 양방향의 강한 화학 자극에 대한 제어 요건을 완수했습니다.");
            } else {
                iconTest.innerText = "[대기]";
                itemTest.classList.remove("done");
            }
        }
    } else {
        if (isInitialOK) {
            showResult(true, "조절 성공: 초기 수소이온 농도(pH)가 목표 범위 요건을 달성했습니다.");
        } else {
            document.getElementById("result-container").style.display = "none";
        }
    }
}

/**
 * 뷰렛 액체 점진적 투약 애니메이션 및 주입 처리
 */
function injectSubstance(type) {
    if (state.isTesting) return;
    
    const config = STAGES[state.currentStage];
    state.isTesting = true;
    state.testSubstance = type;
    
    document.getElementById("slide-ha").disabled = true;
    document.getElementById("slide-a").disabled = true;
    
    const drip = document.getElementById("liquid-drip");
    drip.style.animation = "none";
    drip.offsetHeight; 
    
    if (type === 'acid') {
        drip.style.animation = "drop-acid 1.2s forwards cubic-bezier(0.5, 0, 0, 0.75)";
    } else {
        drip.style.animation = "drop-base 1.2s forwards cubic-bezier(0.5, 0, 0, 0.75)";
    }
    
    setTimeout(() => {
        // 비커 단순 쉐이킹
        canvas.style.transform = "translateY(2px)";
        setTimeout(() => canvas.style.transform = "none", 120);

        const amount = config.testAmount || 0.02;
        if (type === 'acid') {
            state.addedHCl += amount;
        } else {
            state.addedNaOH += amount;
        }
        
        recalculateSystem();
        updateUI();
        
        if (state.currentStage === 3) {
            const initialpH = -Math.log10(solveH(state.initHA, state.initA, 0, 0));
            const finalpH = state.pH;
            const isPass = config.checkTestSuccess(initialpH, finalpH);
            
            if (type === 'acid' && isPass) {
                config.testPassedAcid = true;
                document.getElementById("btn-inject-acid").disabled = true;
            } else if (type === 'base' && isPass) {
                config.testPassedBase = true;
                document.getElementById("btn-inject-base").disabled = true;
            } else {
                showResult(false, `기준 미달: ${type === 'acid' ? '강산' : '강염기'} 투입에 의해 변화율 한계를 위반했습니다.`);
            }
        }
        
        state.isTesting = false;
        checkMissionStatus();
    }, 1100);
}

function showResult(success, text) {
    const container = document.getElementById("result-container");
    const msg = document.getElementById("result-msg");
    const btnNext = document.getElementById("btn-next");
    
    container.style.display = "block";
    msg.innerText = text;
    
    if (success) {
        msg.className = "result-message success";
        state.isStageCleared = true;
        if (state.currentStage === 3) {
            btnNext.style.display = "none";
        } else {
            btnNext.style.display = "block";
        }
    } else {
        msg.className = "result-message fail";
        btnNext.style.display = "none";
        document.getElementById("slide-ha").disabled = false;
        document.getElementById("slide-a").disabled = false;
    }
}

function nextStage() {
    if (state.currentStage < 3) {
        changeStage(state.currentStage + 1);
    }
}

// --- 8. 이벤트 바이너리 바인딩 및 앱 부팅 ---
function initApp() {
    const slideHA = document.getElementById("slide-ha");
    const slideA = document.getElementById("slide-a");
    
    slideHA.addEventListener("input", (e) => {
        state.initHA = parseFloat(e.target.value);
        recalculateSystem();
        updateUI();
    });
    
    slideA.addEventListener("input", (e) => {
        state.initA = parseFloat(e.target.value);
        recalculateSystem();
        updateUI();
    });
    
    changeStage(1);
    renderFlask();
}

window.addEventListener("DOMContentLoaded", initApp);
