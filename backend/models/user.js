const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const Logger = require('../utils/logger');

// 用户Schema定义
const userSchemaDefinition = {
  _id: { type: String },
  username: {
    type: String,
    required: [true, '用户名不能为空'],
    unique: true,
    trim: true,
    minlength: [3, '用户名至少需要3个字符'],
    maxlength: [20, '用户名最多20个字符']
  },
  password: {
    type: String,
    required: [true, '密码不能为空'],
    minlength: [6, '密码至少需要6个字符']
  },
  nickname: {
    type: String,
    trim: true,
    maxlength: [50, '昵称最多50个字符'],
    default: function() {
      return this.username;
    }
  },
  avatar: {
    type: String,
    default: null
  },
  role: {
    type: String,
    enum: ['user', 'admin'],
    default: 'user'
  },
  lastLoginAt: {
    type: Date,
    default: null
  },
  isActive: {
    type: Boolean,
    default: true
  }
};


  const userSchema = new mongoose.Schema(userSchemaDefinition, {
    timestamps: true
  });

  // 密码加密中间件
  userSchema.pre('save', async function(next) {
    if (!this.isModified('password')) return next();
    
    try {
      const salt = await bcrypt.genSalt(10);
      this.password = await bcrypt.hash(this.password, salt);
      next();
    } catch (error) {
      next(error);
    }
  });

  // 验证密码方法
  userSchema.methods.comparePassword = async function(candidatePassword) {
    return bcrypt.compare(candidatePassword, this.password);
  };

  // 转换为JSON时隐藏密码
  userSchema.methods.toJSON = function() {
    const user = this.toObject();
    delete user.password;
    return user;
  };

  userSchema.pre('save', function(next) {
  if (!this._id) {
    this._id = 'mem_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
  }
  next();
  });

  // 静态方法：初始化管理员账号
  userSchema.statics.initAdminUser = async function() {
    try {
      const existingAdmin = await this.findOne({ username: 'admin' });
      if (existingAdmin) {
        Logger.info('管理员账号已存在，跳过初始化');
        return;
      }

      const adminUser = await this.create({
        username: 'admin',
        password: 'admin123',
        nickname: '管理员',
        role: 'admin'
      });

      Logger.info('============================================');
      Logger.info('管理员账号创建成功！');
      Logger.info('用户名: admin');
      Logger.info('密码: admin123');
      Logger.info('============================================');
      return adminUser;
    } catch (error) {
      Logger.error('创建管理员账号失败:', error);
    }
  };

module.exports = mongoose.model('User', userSchema);
