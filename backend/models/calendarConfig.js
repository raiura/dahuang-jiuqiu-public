const mongoose = require('mongoose');

/**
 * 历法配置模型
 * 存储游戏内的时间历法定义：年/月/日/时辰
 */
const calendarConfigSchema = new mongoose.Schema({
  _id: { type: String },
  
  // 关联游戏
  gameId: {
    type: String,
    ref: 'Game',
    required: true
  },
  
  // 历法名称
  calendarName: {
    type: String,
    default: '大荒历',
    trim: true
  },
  
  description: {
    type: String,
    trim: true
  },
  
  // 时间单位定义
  timeUnits: {
    year: {
      name: { type: String, default: '年' },
      symbol: { type: String, default: '年' }
    },
    month: {
      name: { type: String, default: '月' },
      symbol: { type: String, default: '月' },
      daysPerMonth: { type: Number, default: 30 },
      months: [{
        index: Number,
        name: String,
        season: String,
        atmosphere: String
      }]
    },
    day: {
      name: { type: String, default: '日' },
      symbol: { type: String, default: '日' }
    },
    hour: {
      name: { type: String, default: '时辰' },
      symbol: { type: String, default: '时' },
      hoursPerDay: { type: Number, default: 12 },
      hours: [{
        index: Number,
        name: String,
        startHour: Number,
        endHour: Number,
        atmosphere: String
      }]
    }
  },
  
  // 世界原点锚定（皇极经世书：元/会/运/世）
  anchorTime: {
    origin: { type: Number, default: 1 },  // 元 (L8)
    epoch:  { type: Number, default: 1 },  // 会 (L7)
    cycle:  { type: Number, default: 1 },  // 运 (L6)
    era:    { type: Number, default: 1 }   // 世 (L5)
  },

  // 游戏初始时间
  startTime: {
    year: { type: Number, default: 3421 },
    month: { type: Number, default: 1 },
    day: { type: Number, default: 1 },
    hour: { type: Number, default: 0 },
    display: String
  },

  // 时间模式（2026-09-02 雷定音·乙案除险）：flat=平铺绝对年（现役约定·高位恒 1 不进位）/
  // layered=皇极经世分层坐标（year∈1..30 跨世进位——甲案远期目标，启用前全链须先改造）。
  // 消费口：timeEngine.advance 进位闸（flat 时 _carryHighLayers 不触发——B-1 地雷护栏：
  // 平铺年 1,270,000 撞「year>30→year=1,era++」归零式进位=灾难）。
  timeMode: {
    type: String,
    enum: ['flat', 'layered'],
    default: 'flat'
  },

  // 年号区间起点（2026-09-02 雷定音历法模型：轩辕历/天帝历/劫元历=凡俗对大荒历真轴
  // 某段区间的叫法——本字段=该年号区间在大荒历真轴的起点年；主干历（大荒历）无此字段。
  // 消费口：calendarDisplay.toDisplayLabels（编辑器珠标）。皇极经世高位对表候历法专项）
  rangeStart: {
    year: { type: Number }
  }
}, {
  timestamps: true
});

// 索引
calendarConfigSchema.index({ gameId: 1 });

// 生成ID
calendarConfigSchema.pre('save', function(next) {
  if (!this._id) {
    this._id = 'cal_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
  }
  if (!this.startTime.display) {
    this.startTime.display = `${this.calendarName} ${this.startTime.year}年 ${this.startTime.month}月 ${this.startTime.day}日 ${this.timeUnits.hour.hours[this.startTime.hour]?.name || ''}`;
  }
  next();
});

module.exports = mongoose.model('CalendarConfig', calendarConfigSchema);
